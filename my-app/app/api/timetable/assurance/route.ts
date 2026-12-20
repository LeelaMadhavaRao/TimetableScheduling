import { NextRequest, NextResponse } from "next/server"
import { getCurrentDepartmentAdmin, getServiceClient } from "@/lib/server"
import { fairnessReport } from "@/lib/fairness"
import { callSolver } from "@/lib/solver"
import { buildSchedulingContext, evaluateHardConstraints } from "@/supabase/functions/_shared/constraints"
import { computeObjectives, summarizeTimetable, weightedQuality } from "@/supabase/functions/_shared/metrics"
import { mergeOccupancy, type Occupancy, slotKey, type TimetableSlot } from "@/supabase/functions/_shared/scheduling-types"
import { fromSlotRows, loadDepartmentProblem, sectionKeyOf, selectAll, toSlotRows } from "@/supabase/functions/_shared/supabase-context"

// Checks around a timetable that the CP-SAT service answers with a proof:
//   diagnose   - can these sections be scheduled, and if not, why and what is the cheapest fix
//   resilience - which single absences / room closures the timetable cannot absorb
//   repair     - least disruptive repair after absences or closures (nothing is saved)
//   save       - recomputes that repair and stores it as a draft run to review and publish
//   fairness   - how evenly the timetable's inconvenience is shared between faculty

export const maxDuration = 120

interface DisruptionInput {
  type: "faculty" | "room"
  id: string
  days: number[]
}

const ALL_DAYS = [0, 1, 2, 3, 4, 5]
const fail = (message: string, status: number) => NextResponse.json({ success: false, message }, { status })

const asCells = (m: Map<string, Set<string>>) =>
  Object.fromEntries([...m].map(([id, keys]) => [id, [...keys].map((k) => k.split("-").map(Number))]))

function parseDisruptions(value: unknown): DisruptionInput[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > 20) return null
  const out: DisruptionInput[] = []
  for (const d of value) {
    if ((d?.type !== "faculty" && d?.type !== "room") || typeof d.id !== "string" || !Array.isArray(d.days)) return null
    if (!d.days.every((x: unknown) => ALL_DAYS.includes(x as number))) return null
    out.push({ type: d.type, id: d.id, days: d.days })
  }
  return out
}

function disruptionOccupancy(ds: DisruptionInput[]): Occupancy {
  const occupancy: Occupancy = { facultyBusy: new Map(), roomBusy: new Map() }
  for (const d of ds) {
    const map = d.type === "faculty" ? occupancy.facultyBusy : occupancy.roomBusy
    const keys = map.get(d.id) ?? new Set<string>()
    for (const day of d.days.length > 0 ? d.days : ALL_DAYS) for (let p = 1; p <= 8; p++) keys.add(slotKey(day, p))
    map.set(d.id, keys)
  }
  return occupancy
}

export async function POST(request: NextRequest) {
  try {
    const admin = await getCurrentDepartmentAdmin()
    if (!admin) return fail("Only department administrators can check timetables", 403)
    const supabase = getServiceClient()
    const body = await request.json()

    if (body.action === "diagnose") {
      const requested = Array.isArray(body.sectionIds) ? body.sectionIds.filter((x: unknown) => typeof x === "string") : []
      const { data: sections } = await supabase.from("sections").select("id").eq("department_id", admin.departmentId).in("id", requested)
      const ids = (sections || []).map((s) => s.id as string)
      if (ids.length === 0) return fail("Select at least one section of your department", 400)
      const problem = await loadDepartmentProblem(supabase, admin.collegeId, ids)
      if (problem.courses.length === 0) return fail("The selected sections have no subjects assigned", 400)
      if (problem.rooms.length === 0) return fail("Your college has no classrooms configured", 400)
      return NextResponse.json(
        await callSolver("/diagnose", {
          courses: problem.courses,
          rooms: problem.rooms,
          availability: problem.availability,
          busyFaculty: asCells(problem.occupancy.facultyBusy),
          busyRooms: asCells(problem.occupancy.roomBusy),
        }),
      )
    }

    // Everything else works on a finished timetable of this department
    const { data: job } = await supabase
      .from("timetable_jobs")
      .select("id, department_id, section_ids, status, is_published, algorithm_mode")
      .eq("id", String(body.jobId || ""))
      .eq("department_id", admin.departmentId)
      .maybeSingle()
    if (!job || job.status !== "completed") return fail("Choose a completed timetable of your department", 404)

    const { data: rows, error } = await selectAll(() => supabase.from("timetable_optimized").select("*").eq("job_id", job.id).order("id"))
    if (error) return fail(error.message, 500)
    const current: TimetableSlot[] = fromSlotRows(rows)
    if (current.length === 0) return fail("This timetable has no slots", 404)

    if (body.action === "fairness") {
      // A shared teacher's week includes what other departments have published
      const { data: committed, error: committedError } = await selectAll(() =>
        supabase.from("committed_timetable").select("*").eq("college_id", admin.collegeId).order("id"),
      )
      if (committedError) return fail(committedError.message, 500)
      const own = new Set<string>(job.section_ids || [])
      const members = new Set(current.map((s) => s.facultyId))
      const elsewhere = fromSlotRows(committed.filter((r) => !own.has(r.section_id) && members.has(r.faculty_id)))
      return NextResponse.json({ success: true, ...fairnessReport([...current, ...elsewhere]) })
    }

    const problem = await loadDepartmentProblem(supabase, admin.collegeId, job.section_ids || [])
    const payload = {
      courses: problem.courses,
      rooms: problem.rooms,
      availability: problem.availability,
      busyFaculty: asCells(problem.occupancy.facultyBusy),
      busyRooms: asCells(problem.occupancy.roomBusy),
      currentSlots: current,
      allowSubstitutes: body.allowSubstitutes === true,
    }

    if (body.action === "resilience") {
      return NextResponse.json(await callSolver("/resilience", { ...payload, kind: body.kind === "room" ? "room" : "faculty" }))
    }

    if (body.action !== "repair" && body.action !== "save") return fail("Unknown action", 400)
    const disruptions = parseDisruptions(body.disruptions)
    if (!disruptions) return fail("Choose at least one unavailable teacher or room", 400)
    const result = await callSolver("/repair", { ...payload, disruptions })
    if (!result.success) return fail(result.message || `Repair failed its check: ${result.verificationProblems?.[0] ?? "unknown reason"}`, 422)
    const { slots, ...report } = result as { slots: TimetableSlot[] } & Record<string, unknown>

    // Second opinion from the app's own constraint evaluator
    const ctx = buildSchedulingContext(
      problem.courses,
      problem.rooms,
      problem.availability,
      mergeOccupancy(problem.occupancy, disruptionOccupancy(disruptions)),
    )
    const hard = evaluateHardConstraints(slots, ctx)
    const qualityBefore = weightedQuality(computeObjectives(current, ctx))
    if (hard.criticalViolations > 0) return fail("The repair double-books a teacher, room or section and was rejected", 422)
    const summary = summarizeTimetable(slots, ctx)
    if (body.action === "repair") {
      return NextResponse.json({ ...report, hardViolations: hard.totalViolations, qualityBefore, qualityAfter: summary.quality })
    }

    if (!job.is_published) return fail("Publish this timetable before saving a repair of it", 409)
    // The draft must be the repair the administrator reviewed
    if (body.expectedCost !== report.disruptionCost || body.expectedLost !== report.periodsLost) {
      return fail("The timetable data changed since you reviewed this repair. Compute it again.", 409)
    }
    const sectionIds: string[] = job.section_ids || []
    const { data: draft, error: draftError } = await supabase
      .from("timetable_jobs")
      .insert({
        status: "optimizing",
        progress: 80,
        message: "Saving repaired timetable...",
        created_by: admin.id,
        college_id: admin.collegeId,
        department_id: admin.departmentId,
        section_ids: sectionIds,
        section_key: sectionKeyOf(sectionIds),
        algorithm_mode: job.algorithm_mode,
        run_type: "reschedule",
        parent_job_id: job.id,
      })
      .select("id")
      .single()
    if (draftError) return fail(draftError.message, 500)

    const { error: insertError } = await supabase.from("timetable_optimized").insert(toSlotRows(draft.id, slots, admin.id, summary.quality))
    const { error: updateError } = insertError
      ? { error: insertError }
      : await supabase
          .from("timetable_jobs")
          .update({
            status: "completed",
            progress: 100,
            message:
              `${report.provenMinimal ? "Proven minimal" : "Best found"} repair: ${report.periodsMoved} period(s) moved, ` +
              `${report.periodsSubstituted} covered by a substitute, ${report.periodsRoomChanged} room change(s), ${report.periodsLost} lost`,
            metrics: { mode: job.algorithm_mode, final: summary, repair: { ...report, disruptions } },
          })
          .eq("id", draft.id)
    if (updateError) {
      await supabase.from("timetable_jobs").update({ status: "failed", message: `Error saving repair: ${updateError.message}` }).eq("id", draft.id)
      return fail(updateError.message, 500)
    }
    return NextResponse.json({ success: true, jobId: draft.id, message: "Saved as a draft. Review and publish it on the Generate page." })
  } catch (error) {
    console.error("Assurance error:", error)
    const timedOut = error instanceof Error && error.name === "TimeoutError"
    return fail(timedOut ? "The solver took too long. Try fewer sections." : error instanceof Error ? error.message : "Internal server error", 502)
  }
}

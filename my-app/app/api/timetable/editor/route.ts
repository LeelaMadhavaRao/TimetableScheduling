import { NextRequest, NextResponse } from "next/server"
import {
  availabilityRows, checkSlots, courseAssignments, getEditableJob, getJobSlots, loadEditorProblem, lockKey, summarize, toEditorSlots, toSlots,
  type EditorMeta, type SlotRow,
} from "@/lib/editor-server"
import { callSolver } from "@/lib/solver"
import { getCurrentDepartmentAdmin, getServiceClient } from "@/lib/server"
import type { EditorSlot } from "@/lib/timetable-editor"
import type { TimetableSlot } from "@/supabase/functions/_shared/scheduling-types"
import { sectionKeyOf, toSlotRows } from "@/supabase/functions/_shared/supabase-context"

// Everything the drag-and-drop editor needs:
//   GET  ?job=   the timetable, its rules and who is busy elsewhere
//   save         stores the edit. Generated and published timetables are never overwritten:
//                the first save makes an edited copy, later saves update that copy.
//   complete     places missing classes with the solver, moving as few others as possible

export const maxDuration = 60

const fail = (message: string, status: number, extra: object = {}) => NextResponse.json({ success: false, message, ...extra }, { status })

export async function GET(request: NextRequest) {
  try {
    const admin = await getCurrentDepartmentAdmin()
    if (!admin) return fail("Only department administrators can edit timetables", 403)
    const supabase = getServiceClient()
    const job = await getEditableJob(supabase, admin, request.nextUrl.searchParams.get("job") || "")
    if (!job) return fail("This timetable was not found in your department", 404)
    const meta = job.metrics.editor
    const rows = await getJobSlots(supabase, job)
    const problem = await loadEditorProblem(supabase, admin.collegeId, job.section_ids, rows, meta?.teachers || {})
    const { slots, dropped } = toEditorSlots(rows, problem.courses, meta?.locks || [])
    return NextResponse.json({
      success: true, problem, slots, dropped, jobId: job.id, rev: meta?.rev ?? 0, isPublished: job.is_published,
      isEditedCopy: !!meta && !job.published_at,
    })
  } catch (error) {
    console.error("Editor load error:", error)
    return fail("The timetable could not be loaded", 500)
  }
}

const tuple = (r: SlotRow) => [r.section_id, r.subject_id, r.faculty_id, r.classroom_id, r.day_of_week, r.start_period, r.end_period].join("|")

export async function POST(request: NextRequest) {
  try {
    const admin = await getCurrentDepartmentAdmin()
    if (!admin) return fail("Only department administrators can edit timetables", 403)
    const supabase = getServiceClient()
    const body = await request.json()
    const job = await getEditableJob(supabase, admin, String(body.jobId || ""))
    if (!job) return fail("This timetable was not found in your department", 404)

    const teachers: Record<string, string> = {}
    for (const [k, v] of Object.entries(body.teachers || {})) if (typeof v === "string") teachers[k] = v
    const stored = await getJobSlots(supabase, job)
    const problem = await loadEditorProblem(supabase, admin.collegeId, job.section_ids, stored, teachers)
    const checked = checkSlots(body.slots, problem)
    if ("message" in checked) return fail(checked.message, 400)
    const { slots } = checked

    if (body.action === "complete") {
      const result = await callSolver("/complete", {
        courses: courseAssignments(problem),
        rooms: problem.rooms,
        availability: availabilityRows(problem),
        busyFaculty: asCells(problem.busyFaculty),
        busyRooms: asCells(problem.busyRooms),
        lockedSlots: toSlots(slots.filter((s) => s.locked), problem),
        currentSlots: toSlots(slots.filter((s) => !s.locked), problem),
      }, 50_000)
      if (!result.success) return fail(result.message || "The solver's arrangement did not pass its check", 422)
      const placed = (result.slots as TimetableSlot[]).map((s) => {
        const slot = { course: `${s.sectionId}|${s.subjectId}`, facultyId: s.facultyId, roomId: s.classroomId, day: s.day, start: s.startPeriod, length: s.endPeriod - s.startPeriod + 1 }
        return { ...slot, id: lockKey(slot) }
      })
      const merged: EditorSlot[] = [...slots.filter((s) => s.locked).map((s) => ({ ...s, id: lockKey(s) })), ...placed]
      if (summarize(merged, problem).hard.criticalViolations > summarize(slots, problem).hard.criticalViolations) {
        return fail("The solver's arrangement double-books someone and was rejected", 422)
      }
      return NextResponse.json({
        success: true, slots: merged, periodsMoved: result.periodsMoved, periodsLost: result.periodsLost, provenMinimal: result.provenMinimal === true, solveTimeMs: result.solveTimeMs,
      })
    }

    if (body.action !== "save") return fail("Unknown action", 400)
    const previous = job.metrics.editor
    const editable = !!previous && !job.published_at
    if (editable && body.rev !== previous.rev) {
      return fail("This timetable was changed in another tab or by someone else. Reload to see the latest version.", 409, { conflict: true })
    }

    const summary = summarize(slots, problem)
    const meta: EditorMeta = {
      rev: editable ? previous.rev + 1 : 1,
      locks: slots.filter((s) => s.locked).map(lockKey),
      teachers: Object.fromEntries(Object.entries(teachers).filter(([k]) => problem.courses.some((c) => c.key === k))),
      sourceJobId: editable ? previous.sourceJobId : job.id,
    }
    const rows = (jobId: string) => toSlotRows(jobId, toSlots(slots, problem), admin.id, summary.quality)
    const finished = {
      status: "completed",
      progress: 100,
      message: "Edited by hand",
      updated_at: new Date().toISOString(),
      metrics: { mode: job.algorithm_mode, final: summary, editor: meta },
    }

    if (!editable) {
      const { data: copy, error } = await supabase
        .from("timetable_jobs")
        .insert({
          status: "optimizing", progress: 90, message: "Saving edited timetable...", created_by: admin.id, college_id: admin.collegeId, department_id: admin.departmentId,
          section_ids: job.section_ids, section_key: sectionKeyOf(job.section_ids), algorithm_mode: job.algorithm_mode, run_type: "reschedule", parent_job_id: job.id,
        })
        .select("id")
        .single()
      if (error) return fail(error.message, 500)
      const { error: insertError } = slots.length > 0 ? await supabase.from("timetable_optimized").insert(rows(copy.id)) : { error: null }
      const { error: updateError } = insertError ? { error: insertError } : await supabase.from("timetable_jobs").update(finished).eq("id", copy.id)
      if (updateError) {
        await supabase.from("timetable_jobs").delete().eq("id", copy.id)
        return fail(updateError.message, 500)
      }
      return NextResponse.json({ success: true, jobId: copy.id, rev: meta.rev, hard: summary.hard })
    }

    // Only the rows that differ are written. New rows go in first, so a failure half way never loses a class.
    const wanted = rows(job.id)
    const spare = new Map<string, string[]>()
    for (const r of stored) spare.set(tuple(r), [...(spare.get(tuple(r)) || []), r.id!])
    const added = wanted.filter((r) => !spare.get(tuple(r))?.pop())
    const removed = [...spare.values()].flat()
    if (added.length > 0) {
      const { error } = await supabase.from("timetable_optimized").insert(added)
      if (error) return fail(error.message, 500)
    }
    for (let i = 0; i < removed.length; i += 100) {
      const { error } = await supabase.from("timetable_optimized").delete().in("id", removed.slice(i, i + 100))
      if (error) return fail(error.message, 500)
    }
    const { error } = await supabase.from("timetable_jobs").update(finished).eq("id", job.id)
    if (error) return fail(error.message, 500)
    return NextResponse.json({ success: true, jobId: job.id, rev: meta.rev, hard: summary.hard })
  } catch (error) {
    console.error("Editor error:", error)
    return fail(error instanceof Error ? error.message : "Internal server error", 502)
  }
}

const asCells = (m: Record<string, Record<string, string>>) =>
  Object.fromEntries(Object.entries(m).map(([id, cells]) => [id, Object.keys(cells).map((k) => k.split("-").map(Number))]))

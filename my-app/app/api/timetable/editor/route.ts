import { NextRequest, NextResponse } from "next/server"
import {
  checkSlots, findMove, getEditableJob, getJobSlots, isLinked, loadEditorProblem, lockKey, saveEdit, solverProblem, summarize, toEditorSlots, toSlots,
} from "@/lib/editor-server"
import { callSolver } from "@/lib/solver"
import { getCurrentDepartmentAdmin, getServiceClient } from "@/lib/server"
import { Board, type EditorSlot } from "@/lib/timetable-editor"
import type { TimetableSlot } from "@/supabase/functions/_shared/scheduling-types"

// Everything the drag-and-drop editor needs:
//   GET  ?job=   the timetable, its rules and who is busy elsewhere
//   save         stores the edit. Generated and published timetables are never overwritten:
//                the first save makes an edited copy, later saves update that copy.
//   move         moves one class, with the swaps the editor would make (the assistant's "Apply")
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

export async function POST(request: NextRequest) {
  try {
    const admin = await getCurrentDepartmentAdmin()
    if (!admin) return fail("Only department administrators can edit timetables", 403)
    const supabase = getServiceClient()
    const body = await request.json()
    const job = await getEditableJob(supabase, admin, String(body.jobId || ""))
    if (!job) return fail("This timetable was not found in your department", 404)

    const teachers: Record<string, string> = {}
    for (const [k, v] of Object.entries((body.action === "move" ? job.metrics.editor?.teachers : body.teachers) || {})) if (typeof v === "string") teachers[k] = v
    const stored = await getJobSlots(supabase, job)
    const problem = await loadEditorProblem(supabase, admin.collegeId, job.section_ids, stored, teachers)

    // One class to another place, worked out again here so the result is what was shown
    if (body.action === "move") {
      const { slots: now } = toEditorSlots(stored, problem.courses, job.metrics.editor?.locks || [])
      const move = findMove(problem, now, body)
      if ("message" in move) return fail(move.message, 409)
      if (JSON.stringify(move.target.slots.map(lockKey)) !== JSON.stringify(body.expect)) return fail("The timetable changed since this was suggested. Ask again.", 409)
      const moved = new Map(move.target.slots.map((s) => [s.id, s]))
      const saved = await saveEdit(supabase, admin, { job, stored, problem, slots: now.map((s) => moved.get(s.id) ?? s), teachers })
      return NextResponse.json({ success: true, ...saved, message: saved.jobId === job.id ? "Moved" : "Moved in a new draft. The published timetable is unchanged until you publish the draft." })
    }

    const checked = checkSlots(body.slots, problem)
    if ("message" in checked) return fail(checked.message, 400)
    const { slots } = checked

    if (body.action === "complete") {
      // Linked classes need several people at once: they are placed first, then the solver fits the rest around them
      const board = new Board(problem, slots)
      let n = 0
      const first = board.placeMissing(() => `linked-${n++}`, true, true)
      const start = first.placed > 0 ? [...board.slots.values()] : slots
      const fixed = start.filter((s) => s.locked || isLinked(s))
      const ordinary = start.filter((s) => !isLinked(s))
      const result = await callSolver("/complete", {
        ...solverProblem(start, problem),
        lockedSlots: toSlots(ordinary.filter((s) => s.locked), problem),
        currentSlots: toSlots(ordinary.filter((s) => !s.locked), problem),
      }, 50_000)
      if (!result.success) return fail(result.message || "The solver's arrangement did not pass its check", 422)
      const placed = (result.slots as TimetableSlot[]).map((s) => {
        const slot = { course: `${s.sectionId}|${s.subjectId}`, facultyId: s.facultyId, roomId: s.classroomId, day: s.day, start: s.startPeriod, length: s.endPeriod - s.startPeriod + 1 }
        return { ...slot, id: lockKey(slot) }
      })
      const merged: EditorSlot[] = [...fixed.map((s) => ({ ...s, id: lockKey(s) })), ...placed]
      if (summarize(merged, problem).hard.criticalViolations > summarize(slots, problem).hard.criticalViolations) {
        return fail("The solver's arrangement double-books someone and was rejected", 422)
      }
      return NextResponse.json({
        success: true, slots: merged, periodsMoved: result.periodsMoved + first.moved, periodsLost: result.periodsLost + first.left, provenMinimal: result.provenMinimal === true && first.placed + first.left === 0, solveTimeMs: result.solveTimeMs,
      })
    }

    if (body.action !== "save") return fail("Unknown action", 400)
    const previous = job.metrics.editor
    if (previous && !job.published_at && body.rev !== previous.rev) {
      return fail("This timetable was changed in another tab or by someone else. Reload to see the latest version.", 409, { conflict: true })
    }

    const saved = await saveEdit(supabase, admin, { job, stored, problem, slots, teachers })
    return NextResponse.json({ success: true, ...saved })
  } catch (error) {
    console.error("Editor error:", error)
    return fail(error instanceof Error ? error.message : "Internal server error", 502)
  }
}

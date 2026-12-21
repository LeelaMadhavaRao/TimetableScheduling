import type { getServiceClient } from "@/lib/server"
import { callSolver, solverBusy, solverWeek } from "@/lib/solver"
import { placeLinked } from "@/supabase/functions/_shared/linked"
import type { TimetableSlot } from "@/supabase/functions/_shared/scheduling-types"
import { loadDepartmentProblem } from "@/supabase/functions/_shared/supabase-context"

// Questions the solver answers with a proof. Used by the Checks page and by the assistant.

type Db = ReturnType<typeof getServiceClient>

export interface DisruptionInput {
  type: "faculty" | "room"
  id: string
  /** Empty = the whole week */
  days: number[]
}

export interface DiagnoseReport {
  success: true
  verdict: "feasible" | "infeasible" | "undecided"
  conflict: { rule: string; text: string }[]
  conflictMinimal: boolean
  fix: { actions: { text: string }[]; provenCheapest: boolean; verified: boolean } | null
  bottlenecks: unknown[]
  solveTimeMs: number
}

/** Can these sections be scheduled, and if not, why? A message means the question cannot be asked yet. */
export async function diagnose(db: Db, collegeId: string, sectionIds: string[], timeoutMs?: number): Promise<DiagnoseReport | { message: string }> {
  const problem = await loadDepartmentProblem(db, collegeId, sectionIds)
  if (problem.courses.length + problem.activities.length === 0) return { message: "The selected sections have no subjects assigned" }
  if (problem.rooms.length === 0) return { message: "Your college has no classrooms configured" }
  if (problem.alsoNeeded.length > 0) {
    const { data: tied } = await db.from("sections").select("name").in("id", problem.alsoNeeded)
    return { message: `These classes share linked classes with ${(tied || []).map((s) => s.name).join(", ")}. Select those too.` }
  }
  // Linked classes go first, as when generating; the solver checks what is left around them
  const linked = placeLinked(problem.activities, {
    week: problem.week, rooms: problem.rooms, availability: problem.availability, occupancy: problem.occupancy,
    teacherPerDay: problem.options.teacherPerDay ?? new Map(), avoid: problem.options.avoid ?? new Map(), load: new Map(),
  })
  const empty = { success: true as const, conflict: [], conflictMinimal: false, fix: null, bottlenecks: [], solveTimeMs: 0 }
  if (linked.missing.length > 0) {
    return { ...empty, verdict: "undecided", conflict: [...new Set(linked.missing.map(({ activity, reason }) => `${activity.name} has no place: ${reason}`))].map((text) => ({ rule: "Linked class", text })) }
  }
  if (problem.courses.length === 0) return { ...empty, verdict: "feasible" }
  return callSolver(
    "/diagnose",
    {
      courses: problem.courses,
      rooms: problem.rooms,
      availability: problem.availability,
      ...solverBusy(problem.occupancy.facultyBusy, problem.occupancy.roomBusy, linked.slots),
      ...solverWeek(problem.week, Object.fromEntries(problem.options.teacherPerDay ?? [])),
    },
    timeoutMs,
  )
}

/** A finished timetable in the form the solver wants, with linked classes as fixed */
export async function finishedProblem(db: Db, collegeId: string, sectionIds: string[], current: TimetableSlot[], allowSubstitutes: boolean) {
  const problem = await loadDepartmentProblem(db, collegeId, sectionIds)
  const linked = current.filter((s) => s.linkId)
  const ordinary = current.filter((s) => !s.linkId)
  const payload = {
    courses: problem.courses,
    rooms: problem.rooms,
    availability: problem.availability,
    ...solverBusy(problem.occupancy.facultyBusy, problem.occupancy.roomBusy, linked),
    ...solverWeek(problem.week, Object.fromEntries(problem.options.teacherPerDay ?? [])),
    currentSlots: ordinary,
    allowSubstitutes,
  }
  return { problem, linked, ordinary, payload }
}

/** Several teachers and rooms are tied together in a linked class, so a person has to decide */
export const hitsLinked = (linked: TimetableSlot[], disruptions: DisruptionInput[]): string | null =>
  linked.some((s) => disruptions.some((d) => (d.type === "faculty" ? s.facultyId : s.classroomId) === d.id && (d.days.length === 0 || d.days.includes(s.day))))
    ? "This teacher or room is part of a lab batch or combined class. Change the teacher under Groups, or move that class in the editor."
    : null

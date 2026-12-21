// Calls to the CP-SAT service (ilp-solver/), used only by API routes

import { slotKey, type TimetableSlot } from "@/supabase/functions/_shared/scheduling-types"
import type { Week } from "@/supabase/functions/_shared/week"

/** The college week in the form the service wants it */
export const solverWeek = (w: Week, teacherMax: Record<string, number>) => ({
  week: {
    days: w.days, lateYears: w.lateYears, lateDays: w.lateDays, periods: w.periods.length, breaks: w.breaks.filter((b) => b.splits).map((b) => b.after),
    subjectPerDay: w.rules.subjectPerDay, teacherPerDay: w.rules.teacherPerDay, teacherInRow: w.rules.teacherInRow, seats: w.rules.seats,
  },
  teacherMax,
})

type Busy = Map<string, Set<string>>
const toCells = (m: Busy) => Object.fromEntries([...m].map(([id, keys]) => [id, [...keys].map((k) => k.split("-").map(Number))]))

/**
 * Busy teachers, rooms and classes: what other departments published, plus the linked classes
 * of this timetable, which the solver plans around and never moves.
 */
export function solverBusy(facultyBusy: Busy, roomBusy: Busy, linked: TimetableSlot[]) {
  const copy = (m: Busy): Busy => new Map([...m].map(([id, keys]) => [id, new Set(keys)]))
  const faculty = copy(facultyBusy)
  const rooms = copy(roomBusy)
  const sections: Busy = new Map()
  const mark = (m: Busy, id: string, key: string) => {
    if (!m.has(id)) m.set(id, new Set())
    m.get(id)!.add(key)
  }
  for (const s of linked) {
    for (let p = s.startPeriod; p <= s.endPeriod; p++) {
      const key = slotKey(s.day, p)
      mark(faculty, s.facultyId, key)
      mark(rooms, s.classroomId, key)
      mark(sections, s.sectionId, key)
    }
  }
  return { busyFaculty: toCells(faculty), busyRooms: toCells(rooms), busySections: toCells(sections) }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function callSolver(path: string, body: unknown, timeoutMs = 115_000): Promise<any> {
  const url = process.env.ILP_SOLVER_URL
  if (!url) throw new Error("ILP_SOLVER_URL is not configured")
  const response = await fetch(`${url.replace(/\/$/, "")}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (response.status === 404) throw new Error("The solver service does not have this feature yet. Redeploy ilp-solver.")
  if (!response.ok) throw new Error(`Solver service returned ${response.status}`)
  return response.json()
}

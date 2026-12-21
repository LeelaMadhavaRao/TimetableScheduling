// Linked classes: things that happen at the same moment and must move together.
//
//   batches   one class split into batches that rotate round several labs
//   combined  several classes taught together by one teacher in one room
//
// A group is turned into activities, one per weekly session. An activity is stored as ordinary
// timetable rows carrying the same link id, so every list, export and cover screen keeps
// working. Rows with the same link never clash with each other; against everything else they
// obey the usual rules.

import { ClassroomOption, createRng, FacultyAvailabilitySlot, Occupancy, slotKey, TimetableSlot } from "./scheduling-types.ts"
import { calendarProblem, openDays, periodCount, teacherDayProblem, Week } from "./week.ts"

export type GroupKind = "batches" | "combined"

export interface GroupOption {
  subjectId: string
  facultyId: string
  roomType: "theory" | "lab"
}

export interface ClassGroup {
  id: string
  kind: GroupKind
  name: string
  sectionIds: string[]
  /** Sessions a week; for batches it follows from the number of batches and labs */
  sessions: number
  /** Periods of one session */
  length: number
  batches: number
  options: GroupOption[]
}

export interface GroupSection {
  id: string
  name: string
  yearLevel: number
  studentCount: number
}

export interface ActivityPart extends GroupOption {
  sectionIds: string[]
  seats: number
  batch: string | null
}

export interface Activity {
  /** "group:session", stored on every row */
  linkId: string
  groupId: string
  kind: GroupKind
  name: string
  length: number
  sectionIds: string[]
  yearLevels: number[]
  parts: ActivityPart[]
}

export const batchName = (i: number) => `Batch ${i + 1}`
export const batchSessions = (batches: number, labs: number) => Math.max(batches, labs)
/** Sessions a week of any group */
export const sessionsOf = (g: Pick<ClassGroup, "kind" | "sessions" | "batches" | "options">) => (g.kind === "batches" ? batchSessions(g.batches, g.options.length) : g.sessions)

/** What is wrong with a group, or null */
export function groupProblem(g: ClassGroup): string | null {
  if (!g.name.trim()) return "Give the group a name"
  if (g.sectionIds.length === 0) return "Choose at least one class"
  if (g.options.length === 0) return "Choose at least one subject"
  if (!Number.isInteger(g.length) || g.length < 1 || g.length > 8) return "Choose 1 to 8 periods for a session"
  if (g.kind === "combined" && g.sectionIds.length < 2) return "A combined class needs at least two classes"
  if (g.kind === "combined" && g.options.length !== 1) return "A combined class has one subject"
  if (g.kind === "batches" && g.sectionIds.length !== 1) return "Batches split one class"
  if (g.kind === "batches" && (!Number.isInteger(g.batches) || g.batches < 2 || g.batches > 6)) return "Use 2 to 6 batches"
  if (g.kind !== "batches" && (!Number.isInteger(g.sessions) || g.sessions < 1 || g.sessions > 12)) return "Choose 1 to 12 sessions a week"
  if (new Set(g.options.map((o) => o.subjectId)).size < g.options.length) return "The same subject is listed twice"
  if (new Set(g.options.map((o) => o.facultyId)).size < g.options.length) return "These run at the same time, so each needs a different teacher"
  return null
}

export function expandGroup(g: ClassGroup, sections: Map<string, GroupSection>, seatShare: number): Activity[] {
  const own = g.sectionIds.map((id) => sections.get(id)).filter((s): s is GroupSection => !!s)
  if (own.length < g.sectionIds.length || groupProblem(g)) return []
  const students = own.reduce((n, s) => n + s.studentCount, 0)
  const base = { groupId: g.id, kind: g.kind, name: g.name, length: g.length, sectionIds: g.sectionIds, yearLevels: own.map((s) => s.yearLevel) }
  const n = sessionsOf(g)
  if (g.kind === "batches") {
    const perBatch = Math.ceil(students / g.batches)
    return Array.from({ length: n }, (_, s) => ({
      ...base,
      linkId: `${g.id}:${s}`,
      // Session s: batch b takes lab (b + s); over the week every batch takes every lab once
      parts: Array.from({ length: g.batches }, (_, b) => ({ b, o: g.options[(b + s) % n] }))
        .filter((x) => !!x.o)
        .map(({ b, o }) => ({ ...o, sectionIds: g.sectionIds, seats: perBatch, batch: batchName(b) })),
    }))
  }
  const parts = g.options.map((o) => ({
    ...o,
    sectionIds: g.sectionIds,
    seats: Math.floor(students * seatShare),
    batch: null,
  }))
  return Array.from({ length: n }, (_, s) => ({ ...base, linkId: `${g.id}:${s}`, parts }))
}

/** One row per part and section */
export function activityRows(a: Activity, day: number, start: number, rooms: string[]): TimetableSlot[] {
  return a.parts.flatMap((p, i) =>
    p.sectionIds.map((sectionId) => ({
      sectionId, subjectId: p.subjectId, facultyId: p.facultyId, classroomId: rooms[i], day, startPeriod: start, endPeriod: start + a.length - 1, linkId: a.linkId, batch: p.batch,
    })),
  )
}

/** Different free rooms for all parts (own room if usable, else the smallest that fits), or null */
export function roomsForParts(parts: { roomType: string; seats: number }[], rooms: ClassroomOption[], free: (roomId: string) => boolean, keep: string[] = []): string[] | null {
  const open = rooms.filter((r) => free(r.id)).sort((a, b) => a.capacity - b.capacity || a.name.localeCompare(b.name))
  const fits = (r: ClassroomOption, p: { roomType: string; seats: number }) => r.roomType === p.roomType && r.capacity >= p.seats
  const out: string[] = new Array(parts.length).fill("")
  const taken = new Set<string>()
  parts.forEach((p, i) => {
    const r = open.find((x) => x.id === keep[i])
    if (r && fits(r, p) && !taken.has(r.id)) {
      out[i] = r.id
      taken.add(r.id)
    }
  })
  const order = parts.map((_, i) => i).filter((i) => !out[i]).sort((a, b) => parts[b].seats - parts[a].seats)
  for (const i of order) {
    const r = open.find((x) => !taken.has(x.id) && fits(x, parts[i]))
    // A kept room may be the only one for another part: try once more without keeping any
    if (!r) return keep.length > 0 ? roomsForParts(parts, rooms, free) : null
    out[i] = r.id
    taken.add(r.id)
  }
  return out
}

export interface LinkedProblem {
  week: Week
  rooms: ClassroomOption[]
  availability: FacultyAvailabilitySlot[]
  occupancy: Occupancy
  teacherPerDay: Map<string, number>
  avoid: Map<string, Set<string>>
  /** Periods each teacher still has to teach besides the linked ones; busy people go first */
  load: Map<string, number>
}

export interface LinkedResult {
  slots: TimetableSlot[]
  missing: { activity: Activity; reason: string }[]
}

/**
 * Places all activities before the ordinary classes, because they need several people free at
 * once. Squeaky-wheel search: whatever could not be placed moves to the front of the next try.
 */
export function placeLinked(activities: Activity[], p: LinkedProblem, seed = 1, tries = 60): LinkedResult {
  const rng = createRng(seed)
  const available = new Map<string, Set<string>>()
  for (const a of p.availability) {
    if (!available.has(a.facultyId)) available.set(a.facultyId, new Set())
    for (let q = a.startPeriod; q <= a.endPeriod; q++) available.get(a.facultyId)!.add(slotKey(a.dayOfWeek, q))
  }
  const blame = new Map(activities.map((a) => [a.linkId, 0]))
  const size = (a: Activity) => a.length * 10 + a.parts.length * 4 + a.sectionIds.length * 4 + a.parts.reduce((n, x) => n + (p.load.get(x.facultyId) || 0), 0) / 10
  let best: LinkedResult | null = null

  for (let t = 0; t < tries; t++) {
    const order = [...activities].sort((a, b) => blame.get(b.linkId)! + size(b) - blame.get(a.linkId)! - size(a))
    const busy = new Set<string>()
    const groupDay = new Map<string, number>()
    const result: LinkedResult = { slots: [], missing: [] }
    for (const a of order) {
      const options: { day: number; start: number; score: number }[] = []
      const reasons = new Map<string, number>()
      const blocked = (why: string) => reasons.set(why, (reasons.get(why) || 0) + 1)
      for (const day of openDays(p.week)) {
        for (let start = 1; start + a.length - 1 <= periodCount(p.week); start++) {
          const why = activityProblem(a, day, start, p, available, busy)
          if (why) {
            blocked(why)
            continue
          }
          // Spread a group over the week, prefer early periods, respect "rather not"
          let score = (groupDay.get(`${a.groupId}|${day}`) || 0) * 50 + day * 0.5 + start * 0.3 + rng() * (t === 0 ? 1 : 6)
          for (const part of a.parts) for (let q = start; q < start + a.length; q++) if (p.avoid.get(part.facultyId)?.has(slotKey(day, q))) score += 8
          options.push({ day, start, score })
        }
      }
      options.sort((x, y) => x.score - y.score)
      let placed = false
      for (const o of options) {
        const rooms = roomsForParts(a.parts, p.rooms, (id) => {
          for (let q = o.start; q < o.start + a.length; q++) {
            const key = slotKey(o.day, q)
            if (busy.has(`r|${id}|${key}`) || p.occupancy.roomBusy.get(id)?.has(key)) return false
          }
          return true
        })
        if (!rooms) {
          blocked("no free room is big enough")
          continue
        }
        const rows = activityRows(a, o.day, o.start, rooms)
        for (const row of rows) {
          for (let q = row.startPeriod; q <= row.endPeriod; q++) {
            const key = slotKey(row.day, q)
            busy.add(`s|${row.sectionId}|${key}`).add(`f|${row.facultyId}|${key}`).add(`r|${row.classroomId}|${key}`)
          }
        }
        groupDay.set(`${a.groupId}|${o.day}`, (groupDay.get(`${a.groupId}|${o.day}`) || 0) + 1)
        result.slots.push(...rows)
        placed = true
        break
      }
      if (!placed) {
        // "Too short" is normal near the end of every day; name it only when nothing else applies
        const why = [...reasons].filter(([r]) => r !== TOO_SHORT).sort((x, y) => y[1] - x[1])[0]?.[0]
        result.missing.push({ activity: a, reason: why ?? TOO_SHORT })
        blame.set(a.linkId, blame.get(a.linkId)! + 100)
      }
    }
    if (!best || result.missing.length < best.missing.length) best = result
    if (best.missing.length === 0) break
  }
  return best ?? { slots: [], missing: [] }
}

const TOO_SHORT = "no part of the week is long enough for it"

/** Why an activity cannot be at this time (rooms aside), in the words shown to the user, or null */
function activityProblem(a: Activity, day: number, start: number, p: LinkedProblem, available: Map<string, Set<string>>, busy: Set<string>): string | null {
  for (const y of a.yearLevels) if (calendarProblem(p.week, day, start, start + a.length - 1, y)) return TOO_SHORT
  for (let q = start; q < start + a.length; q++) {
    const key = slotKey(day, q)
    for (const id of a.sectionIds) if (busy.has(`s|${id}|${key}`)) return "its classes are in another linked class"
    for (const { facultyId } of a.parts) {
      if (busy.has(`f|${facultyId}|${key}`) || p.occupancy.facultyBusy.get(facultyId)?.has(key)) return "its teachers are teaching elsewhere"
      if (available.has(facultyId) && !available.get(facultyId)!.has(key)) return "its teachers are not all available together"
    }
  }
  const rules = p.week.rules
  for (const { facultyId } of a.parts) {
    const perDay = p.teacherPerDay.get(facultyId) || rules.teacherPerDay
    if (!perDay && !rules.teacherInRow) continue
    const used = (q: number) => (q >= start && q < start + a.length) || busy.has(`f|${facultyId}|${slotKey(day, q)}`) || !!p.occupancy.facultyBusy.get(facultyId)?.has(slotKey(day, q))
    if (teacherDayProblem(p.week, used, perDay, rules.teacherInRow)) return "a teacher would go over the daily limit"
  }
  return null
}

/** Sections that have to be generated together with the chosen ones */
export function sectionsTiedTo(groups: Pick<ClassGroup, "sectionIds">[], chosen: string[]): string[] {
  const out = new Set(chosen)
  for (let grew = true; grew; ) {
    grew = false
    for (const g of groups) {
      if (!g.sectionIds.some((id) => out.has(id))) continue
      for (const id of g.sectionIds) {
        if (out.has(id)) continue
        out.add(id)
        grew = true
      }
    }
  }
  return [...out]
}

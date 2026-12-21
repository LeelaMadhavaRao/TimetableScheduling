// Rules and suggestions behind the drag-and-drop editor. No React and no database here, so
// the same code runs in the browser while a class is dragged, on the server when the edit is
// saved, and in tests (npm test).
//
// A drop is never just "refused": for every cell the editor knows whether the class fits,
// would swap with another class, would push another class to a free place, or is blocked - and
// in plain words why.

import { activityRows, roomsForParts, type Activity } from "../supabase/functions/_shared/linked.ts"
import type { ClassroomOption, TimetableSlot } from "../supabase/functions/_shared/scheduling-types.ts"
import { slotKey } from "../supabase/functions/_shared/scheduling-types.ts"
import { calendarProblem, dayCount, DEFAULT_WEEK, periodCount, teacherDayProblem, WEEK_DAY_CODES, type Week } from "../supabase/functions/_shared/week.ts"

export interface EditorCourse {
  /** "sectionId|subjectId", or "link|..." for one session of a linked class */
  key: string
  sectionId: string
  sectionName: string
  subjectId: string
  subjectName: string
  subjectCode: string
  type: "theory" | "lab"
  periods: number
  facultyId: string
  students: number
  yearLevel: number
  /** Teachers who may take this subject */
  teacherIds: string[]
  /** Periods of one lab session; unset = all weekly periods in one go */
  blockLength?: number
  /** Lab batches or combined class: several classes, teachers and rooms moving as one */
  link?: Activity
  /** Short name of each part, e.g. "DBMSL · Batch 1" */
  partNames?: string[]
  /** Full subject name of each part */
  partSubjects?: string[]
}

export interface EditorSlot {
  id: string
  course: string
  facultyId: string
  roomId: string
  day: number
  start: number
  length: number
  locked?: boolean
  /** Linked classes: one room per part (roomId is the first) */
  rooms?: string[]
}

export interface EditorProblem {
  courses: EditorCourse[]
  rooms: ClassroomOption[]
  faculty: { id: string; code: string; name: string }[]
  /** Teacher id -> "day-period" keys; a teacher without an entry is available all week */
  availability: Record<string, string[]>
  /** Published classes of sections outside this timetable: id -> "day-period" -> who is there */
  busyFaculty: Record<string, Record<string, string>>
  busyRooms: Record<string, Record<string, string>>
  /** College timings and rules; unset = the original ones */
  week?: Week
  /** Teachers with their own daily limit */
  teacherMax?: Record<string, number>
  /** Teacher id -> "day-period" keys they would rather not teach */
  avoid?: Record<string, string[]>
}

/** A class that still needs a time */
export interface MissingClass {
  course: string
  length: number
  count: number
}

export interface Blocker {
  kind: "calendar" | "section" | "teacher" | "elsewhere" | "availability" | "daily-limit" | "teacher-limit" | "room"
  text: string
  /** Class of this timetable that is in the way and could be moved instead */
  slotId?: string
}

export type TargetKind = "here" | "free" | "swap" | "shift" | "blocked"

export interface Target {
  day: number
  start: number
  kind: TargetKind
  /** Why it is blocked, or what dropping here would do */
  notes: string[]
  /** Classes to write if the drop is accepted (the dragged one first) */
  slots: EditorSlot[]
  /** Lower is better; only comparable between targets of the same class */
  penalty: number
}

export const placeLabel = (day: number, start: number, length = 1) =>
  `${WEEK_DAY_CODES[day]} P${start}${length > 1 ? `–${start + length - 1}` : ""}`

const MAX_PUSHED_CLASSES = 3

export const sectionsOf = (c: EditorCourse): string[] => c.link?.sectionIds ?? [c.sectionId]
/** Labs and linked classes move as one block; theory one period at a time */
export const isBlock = (c: EditorCourse): boolean => c.type === "lab" || !!c.link
export const teachersOf = (s: EditorSlot, c: EditorCourse | undefined): string[] => (c?.link ? c.link.parts.map((p) => p.facultyId) : [s.facultyId])
export const roomsOf = (s: EditorSlot): string[] => s.rooms ?? [s.roomId]

export class Board {
  readonly slots = new Map<string, EditorSlot>()
  readonly courses: Map<string, EditorCourse>
  private rooms: Map<string, ClassroomOption>
  private faculty: Map<string, { code: string; name: string }>
  private available = new Map<string, Set<string>>()
  private avoid = new Map<string, Set<string>>()
  readonly week: Week
  readonly days: number
  readonly periods: number
  /** "kind|id|day-period" -> ids of the classes there */
  private at = new Map<string, string[]>()

  constructor(readonly problem: EditorProblem, slots: Iterable<EditorSlot>) {
    this.courses = new Map(problem.courses.map((c) => [c.key, c]))
    this.rooms = new Map(problem.rooms.map((r) => [r.id, r]))
    this.faculty = new Map(problem.faculty.map((f) => [f.id, f]))
    for (const [id, keys] of Object.entries(problem.availability)) this.available.set(id, new Set(keys))
    for (const [id, keys] of Object.entries(problem.avoid ?? {})) this.avoid.set(id, new Set(keys))
    this.week = problem.week ?? DEFAULT_WEEK
    this.days = dayCount(this.week)
    this.periods = periodCount(this.week)
    for (const s of slots) this.add(s)
  }

  // --- occupancy -----------------------------------------------------------

  private keysOf(s: EditorSlot): string[] {
    const c = this.courses.get(s.course)
    const who = new Set([...(c ? sectionsOf(c) : []).map((id) => `s|${id}`), ...teachersOf(s, c).map((id) => `f|${id}`), ...roomsOf(s).map((id) => `r|${id}`)])
    return Array.from({ length: s.length }, (_, i) => slotKey(s.day, s.start + i)).flatMap((cell) => [...who].map((w) => `${w}|${cell}`))
  }

  add(s: EditorSlot): void {
    if (this.slots.has(s.id)) this.remove(s.id)
    this.slots.set(s.id, s)
    for (const k of this.keysOf(s)) {
      const list = this.at.get(k)
      if (list) list.push(s.id)
      else this.at.set(k, [s.id])
    }
  }

  remove(id: string): void {
    const s = this.slots.get(id)
    if (!s) return
    this.slots.delete(id)
    for (const k of this.keysOf(s)) this.at.set(k, (this.at.get(k) || []).filter((x) => x !== id))
  }

  /** Other classes of this timetable using a section ("s"), teacher ("f") or room ("r") then */
  private others(kind: "s" | "f" | "r", id: string, cell: string, self: string): string[] {
    return (this.at.get(`${kind}|${id}|${cell}`) || []).filter((x) => x !== self)
  }

  // --- names ---------------------------------------------------------------

  teacherName = (id: string) => this.faculty.get(id)?.name ?? "Unknown teacher"
  roomName = (id: string) => this.rooms.get(id)?.name ?? "No room"
  describe(id: string): string {
    const s = this.slots.get(id)
    const c = s && this.courses.get(s.course)
    return c ? `${c.subjectCode} (${c.sectionName})` : "another class"
  }
  private sectionName(id: string): string {
    for (const c of this.courses.values()) if (!c.link && c.sectionId === id) return c.sectionName
    return "The class"
  }

  // --- rules ---------------------------------------------------------------

  private roomFits(c: EditorCourse, r: ClassroomOption): boolean {
    return r.roomType === c.type && r.capacity >= Math.floor(c.students * this.week.rules.seats)
  }

  private roomFree(s: EditorSlot, roomId: string): boolean {
    for (let p = s.start; p < s.start + s.length; p++) {
      const cell = slotKey(s.day, p)
      if (this.problem.busyRooms[roomId]?.[cell] || this.others("r", roomId, cell, s.id).length > 0) return false
    }
    return true
  }

  private sameDayPeriods(s: EditorSlot): number {
    let n = 0
    for (const o of this.slots.values()) if (o.id !== s.id && o.course === s.course && o.day === s.day) n += o.length
    return n
  }

  /** Everything that stops this class from being here, except its room */
  timeBlockers(s: EditorSlot): Blocker[] {
    const c = this.courses.get(s.course)
    if (!c) return [{ kind: "calendar", text: "This subject is no longer assigned to the class" }]
    for (const year of c.link?.yearLevels ?? [c.yearLevel]) {
      const text = calendarProblem(this.week, s.day, s.start, s.start + s.length - 1, year)
      if (text) return [{ kind: "calendar", text }]
    }
    const out: Blocker[] = []
    const seen = new Set<string>()
    const push = (b: Blocker) => {
      if (!seen.has(b.text)) out.push(b)
      seen.add(b.text)
    }
    const teachers = teachersOf(s, c)
    for (let p = s.start; p < s.start + s.length; p++) {
      const cell = slotKey(s.day, p)
      for (const section of sectionsOf(c)) {
        for (const id of this.others("s", section, cell, s.id)) push({ kind: "section", slotId: id, text: `${this.sectionName(section)} already has ${this.describe(id)}` })
      }
      for (const f of teachers) {
        const teacher = this.teacherName(f)
        for (const id of this.others("f", f, cell, s.id)) push({ kind: "teacher", slotId: id, text: `${teacher} is teaching ${this.describe(id)}` })
        const elsewhere = this.problem.busyFaculty[f]?.[cell]
        if (elsewhere) push({ kind: "elsewhere", text: `${teacher} is teaching ${elsewhere}` })
        if (this.available.has(f) && !this.available.get(f)!.has(cell)) push({ kind: "availability", text: `${teacher} is not available at this time` })
      }
    }
    const most = this.week.rules.subjectPerDay
    if (!isBlock(c) && this.sameDayPeriods(s) + s.length > most) {
      push({ kind: "daily-limit", text: `${c.sectionName} already has ${c.subjectCode} ${most === 1 ? "that day" : most === 2 ? "twice that day" : `${most} times that day`}` })
    }
    if (c.type === "lab" && !c.link && this.sameDayPeriods(s) > 0) push({ kind: "daily-limit", text: `${c.sectionName} already has a session of ${c.subjectCode} that day` })
    for (const f of teachers) {
      const perDay = this.problem.teacherMax?.[f] || this.week.rules.teacherPerDay
      const inRow = this.week.rules.teacherInRow
      if (!perDay && !inRow) continue
      const day = this.dayOf("f", f, s.day, s.id)
      const over = teacherDayProblem(this.week, (p) => !!day[p] || (p >= s.start && p < s.start + s.length), perDay, inRow)
      if (over) push({ kind: "teacher-limit", text: `${this.teacherName(f)} would teach more than ${over === "day" ? `${perDay} periods that day` : `${inRow} periods in a row`}` })
    }
    return out
  }

  private roomProblem(s: EditorSlot, roomId: string, type: string, seats: number, students: number): Blocker | null {
    const r = this.rooms.get(roomId)
    if (!r) return { kind: "room", text: "No room chosen" }
    if (r.roomType !== type) return { kind: "room", text: `${r.name} is a ${r.roomType === "lab" ? "lab" : "classroom"}, not a ${type === "lab" ? "lab" : "classroom"}` }
    if (r.capacity < seats) return { kind: "room", text: `${r.name} has ${r.capacity} seats for ${students} students` }
    for (let p = s.start; p < s.start + s.length; p++) {
      const cell = slotKey(s.day, p)
      const elsewhere = this.problem.busyRooms[roomId]?.[cell]
      if (elsewhere) return { kind: "room", text: `${r.name} is used by ${elsewhere}` }
      const other = this.others("r", roomId, cell, s.id)[0]
      if (other) return { kind: "room", slotId: other, text: `${r.name} is used by ${this.describe(other)}` }
    }
    return null
  }

  roomBlocker(s: EditorSlot): Blocker | null {
    const c = this.courses.get(s.course)
    if (!c) return { kind: "room", text: "No room chosen" }
    if (!c.link) return this.roomProblem(s, s.roomId, c.type, Math.floor(c.students * this.week.rules.seats), c.students)
    const rooms = roomsOf(s)
    for (const [i, p] of c.link.parts.entries()) {
      if (rooms.indexOf(rooms[i]) < i) return { kind: "room", text: `${this.roomName(rooms[i])} is chosen twice` }
      const b = this.roomProblem(s, rooms[i] ?? "", p.roomType, p.seats, p.seats)
      if (b) return b
    }
    return null
  }

  blockers(s: EditorSlot): Blocker[] {
    const room = this.roomBlocker(s)
    return room ? [...this.timeBlockers(s), room] : this.timeBlockers(s)
  }

  /** The class with a usable room (its own if possible, else the smallest that fits), or null */
  withRoom(s: EditorSlot): EditorSlot | null {
    const c = this.courses.get(s.course)
    if (!c) return null
    if (c.link) {
      const rooms = roomsForParts(c.link.parts, this.problem.rooms, (id) => this.roomFree(s, id), s.rooms)
      return rooms ? { ...s, rooms, roomId: rooms[0] } : null
    }
    const own = this.rooms.get(s.roomId)
    if (own && this.roomFits(c, own) && this.roomFree(s, own.id)) return s
    let best: ClassroomOption | null = null
    for (const r of this.rooms.values()) {
      if (!this.roomFits(c, r) || !this.roomFree(s, r.id)) continue
      if (!best || r.capacity < best.capacity || (r.capacity === best.capacity && r.name < best.name)) best = r
    }
    return best ? { ...s, roomId: best.id } : null
  }

  // --- quality of a place --------------------------------------------------

  private dayOf(kind: "s" | "f", id: string, day: number, self: string): boolean[] {
    const used: boolean[] = []
    for (let p = 1; p <= this.periods; p++) {
      const cell = slotKey(day, p)
      used[p] = this.others(kind, id, cell, self).length > 0 || (kind === "f" && !!this.problem.busyFaculty[id]?.[cell])
    }
    return used
  }

  private static gaps(used: boolean[]): number {
    const ps = used.flatMap((u, p) => (u ? [p] : []))
    return ps.length === 0 ? 0 : ps[ps.length - 1] - ps[0] + 1 - ps.length
  }

  /** Idle periods this place adds (positive) or closes (negative), and whether it is a new day */
  private effect(kind: "s" | "f", id: string, s: EditorSlot): { gaps: number; newDay: boolean } {
    const before = this.dayOf(kind, id, s.day, s.id)
    const after = before.slice()
    for (let p = s.start; p < s.start + s.length; p++) after[p] = true
    return { gaps: Board.gaps(after) - Board.gaps(before), newDay: !before.some(Boolean) }
  }

  private rate(s: EditorSlot): { penalty: number; notes: string[] } {
    const c = this.courses.get(s.course)!
    const teachers = teachersOf(s, c)
    const sum = (kind: "s" | "f", ids: string[]) => {
      const all = ids.map((id) => this.effect(kind, id, s))
      return { gaps: all.reduce((n, e) => n + e.gaps, 0), newDay: all.some((e) => e.newDay) }
    }
    const section = sum("s", sectionsOf(c))
    const teacher = sum("f", teachers)
    const repeat = !isBlock(c) && this.sameDayPeriods(s) > 0
    const late = s.start + s.length - 1 > this.periods - 2
    const unwelcome = teachers.some((f) => Array.from({ length: s.length }, (_, i) => slotKey(s.day, s.start + i)).some((k) => this.avoid.get(f)?.has(k)))
    const notes: string[] = []
    if (section.gaps < 0) notes.push(`Closes a gap for ${c.sectionName}`)
    if (section.gaps > 0) notes.push(`Leaves ${c.sectionName} ${section.gaps} idle`)
    if (teacher.gaps < 0) notes.push("Closes a gap for the teacher")
    if (teacher.gaps > 0) notes.push(`Teacher waits ${teacher.gaps}`)
    if (teacher.newDay) notes.push("Extra day for the teacher")
    if (repeat) notes.push("Second time that day")
    if (late) notes.push("Late in the day")
    if (unwelcome) notes.push("The teacher would rather not teach then")
    if (notes.length === 0) notes.push("No new gaps")
    const penalty = 4 * section.gaps + 2 * teacher.gaps + (teacher.newDay ? 2 : 0) + (repeat ? 3 : 0) + (late ? 2 : 0) + (unwelcome ? 6 : 0) + s.start * 0.1
    return { penalty, notes }
  }

  // --- what happens if a class is dropped somewhere ------------------------

  /** Best place that needs no other class to move, or null */
  private bestFree(s: EditorSlot, avoid?: EditorSlot): EditorSlot | null {
    let best: EditorSlot | null = null
    let bestPenalty = Infinity
    for (let day = 0; day < this.days; day++) {
      for (let start = 1; start + s.length - 1 <= this.periods; start++) {
        if (avoid && avoid.day === day && avoid.start === start) continue
        const moved = { ...s, day, start }
        if (this.timeBlockers(moved).length > 0) continue
        const placed = this.withRoom(moved)
        if (!placed) continue
        const penalty = this.rate(placed).penalty + (roomsOf(placed).join() === roomsOf(s).join() ? 0 : 1)
        if (penalty < bestPenalty) [best, bestPenalty] = [placed, penalty]
      }
    }
    return best
  }

  /** Outcome of dropping `dragged` at day/start. The dragged class may come from the tray. */
  target(dragged: EditorSlot, day: number, start: number): Target {
    const origin = this.slots.get(dragged.id) || null
    const wanted: EditorSlot = { ...dragged, day, start }
    const result = (kind: TargetKind, notes: string[], slots: EditorSlot[] = [], penalty = 1000): Target => ({ day, start, kind, notes, slots, penalty })
    if (origin && origin.day === day && origin.start === start) return result("here", ["Already here"])
    if (origin?.locked) return result("blocked", ["This class is locked"])

    const blockers = this.timeBlockers(wanted)
    const inTheWay = [...new Set(blockers.flatMap((b) => b.slotId ?? []))]
    // A limit may still be met once the class in the way has gone; the trial below checks again
    const fixed = blockers.filter((b) => !b.slotId && (inTheWay.length === 0 || !b.kind.endsWith("-limit")))
    if (fixed.length > 0) return result("blocked", fixed.map((b) => b.text))

    if (inTheWay.length === 0) {
      const placed = this.withRoom(wanted)
      if (!placed) return result("blocked", [this.noRoomText(wanted)])
      const { penalty, notes } = this.rate(placed)
      const now = roomsOf(placed)
      const roomChanged = dragged.roomId !== "" && now.join() !== roomsOf(dragged).join()
      return result("free", roomChanged ? [...notes, now.length > 1 ? "Rooms change" : `Room changes to ${this.roomName(placed.roomId)}`] : notes, [placed], penalty + (roomChanged ? 1 : 0))
    }

    const reasons = blockers.map((b) => b.text)
    const others = inTheWay.map((id) => this.slots.get(id)!)
    const locked = others.find((o) => o.locked)
    if (locked) return result("blocked", [...reasons, `${this.describe(locked.id)} is locked`])
    if (others.length > MAX_PUSHED_CLASSES) return result("blocked", reasons)

    // Trial on the live board, always undone below
    const restore = [...others, ...(origin ? [origin] : [])]
    const trial: EditorSlot[] = []
    const undo = () => {
      for (const s of trial) this.remove(s.id)
      for (const s of restore) this.add(s)
    }
    const put = (s: EditorSlot | null): boolean => {
      if (!s) return false
      this.add(s)
      trial.push(s)
      return true
    }
    const clear = () => {
      for (const s of trial) this.remove(s.id)
      trial.length = 0
    }
    for (const s of restore) this.remove(s.id)
    try {
      if (this.timeBlockers(wanted).length > 0) return result("blocked", reasons)
      const penalty = this.rate(wanted).penalty

      // 1. Straight swap: the classes in the way take the place the dragged one leaves
      if (origin) {
        const swapped = others.map((o) => ({ ...o, day: origin.day, start: origin.start + (o.start - start) }))
        const inside = swapped.every((o) => o.start >= origin.start && o.start + o.length <= origin.start + origin.length)
        if (inside && put(this.withRoom(wanted)) && swapped.every((o) => this.timeBlockers(o).length === 0 && put(this.withRoom(o)))) {
          return result("swap", [`Swaps with ${others.map((o) => this.label(o)).join(", ")}`, ...this.roomNotes(trial, [dragged, ...others])], [...trial], 20 + penalty)
        }
        clear()
      }

      // 2. Make room: the classes in the way move to their best free place
      if (put(this.withRoom(wanted))) {
        const pushed = [...others].sort((a, b) => b.length - a.length)
        if (pushed.every((o) => put(this.bestFree(o)))) {
          const notes = trial.slice(1).map((o) => `${this.label(o)} moves to ${placeLabel(o.day, o.start, o.length)}`)
          return result("shift", notes, [...trial], 40 + 10 * pushed.length + penalty)
        }
      }
      return result("blocked", [...reasons, "Nowhere free to move the class in the way"])
    } finally {
      undo()
    }
  }

  private label(s: EditorSlot): string {
    const c = this.courses.get(s.course)
    return c ? `${c.subjectCode} (${c.sectionName})` : "a class"
  }

  private roomNotes(now: EditorSlot[], before: EditorSlot[]): string[] {
    return now.flatMap((s) => {
      const old = before.find((b) => b.id === s.id)
      return old && old.roomId !== "" && roomsOf(old).join() !== roomsOf(s).join() ? [`${this.label(s)} uses ${roomsOf(s).map(this.roomName).join(", ")}`] : []
    })
  }

  private noRoomText(s: EditorSlot): string {
    const c = this.courses.get(s.course)!
    if (c.link) return `Not enough suitable rooms are free for ${c.link.parts.length === 1 ? "this class" : `its ${c.link.parts.length} parts`}`
    const fitting = [...this.rooms.values()].filter((r) => this.roomFits(c, r)).length
    return fitting === 0 ? `No ${c.type === "lab" ? "lab" : "classroom"} is big enough for ${c.students} students` : `All ${fitting} suitable ${c.type === "lab" ? "labs" : "rooms"} are in use`
  }

  /** Every start in the week, keyed "day-period" */
  targets(dragged: EditorSlot): Map<string, Target> {
    const out = new Map<string, Target>()
    for (let day = 0; day < this.days; day++) {
      for (let p = 1; p <= this.periods; p++) out.set(slotKey(day, p), this.target(dragged, day, p))
    }
    return out
  }

  // --- choices for one class ----------------------------------------------

  /** Rooms for a class, or for one part of a linked class */
  roomOptions(s: EditorSlot, part = 0): { id: string; name: string; capacity: number; blocker: string | null }[] {
    const c = this.courses.get(s.course)
    if (!c) return []
    const p = c.link?.parts[part]
    const type = p?.roomType ?? c.type
    const others = c.link ? roomsOf(s).filter((_, i) => i !== part) : []
    const check = (id: string) =>
      others.includes(id) ? "Used by another part" : this.roomProblem(s, id, type, p?.seats ?? Math.floor(c.students * this.week.rules.seats), p?.seats ?? c.students)?.text ?? null
    return [...this.rooms.values()]
      .filter((r) => r.roomType === type)
      .map((r) => ({ id: r.id, name: r.name, capacity: r.capacity, blocker: check(r.id) }))
      .sort((a, b) => Number(!!a.blocker) - Number(!!b.blocker) || a.capacity - b.capacity || a.name.localeCompare(b.name))
  }

  /** Teachers of the subject, with the placed classes each one could not take over */
  teacherOptions(course: string): { id: string; name: string; clashes: { slotId: string; text: string }[] }[] {
    const c = this.courses.get(course)
    if (!c) return []
    const placed = [...this.slots.values()].filter((s) => s.course === course)
    return c.teacherIds
      .map((id) => ({
        id,
        name: this.teacherName(id),
        clashes: placed.flatMap((s) => {
          const b = this.timeBlockers({ ...s, facultyId: id }).find((x) => x.kind === "teacher" || x.kind === "elsewhere" || x.kind === "availability" || x.kind === "teacher-limit")
          return b ? [{ slotId: s.id, text: `${placeLabel(s.day, s.start, s.length)}: ${b.text}` }] : []
        }),
      }))
      .sort((a, b) => a.clashes.length - b.clashes.length || a.name.localeCompare(b.name))
  }

  // --- whole timetable -----------------------------------------------------

  missing(): MissingClass[] {
    const placed = new Map<string, number>()
    for (const s of this.slots.values()) placed.set(s.course, (placed.get(s.course) || 0) + s.length)
    return this.problem.courses.flatMap((c) => {
      const left = c.periods - (placed.get(c.key) || 0)
      if (left <= 0) return []
      if (!isBlock(c)) return [{ course: c.key, length: 1, count: left }]
      const unit = Math.min(left, (!c.link && c.blockLength) || left)
      const rest = left % unit
      return [{ course: c.key, length: unit, count: Math.floor(left / unit) }, ...(rest > 0 ? [{ course: c.key, length: rest, count: 1 }] : [])]
    })
  }

  /** Rule breaks already in the timetable, one entry per class */
  problems(): { slotId: string; texts: string[] }[] {
    return [...this.slots.values()].flatMap((s) => {
      const texts = this.blockers(s).map((b) => b.text)
      return texts.length > 0 ? [{ slotId: s.id, texts }] : []
    })
  }

  idlePeriods(): { classes: number; teachers: number } {
    const sections = new Set<string>()
    const teachers = new Set<string>()
    for (const s of this.slots.values()) {
      const c = this.courses.get(s.course)
      if (c) for (const id of sectionsOf(c)) sections.add(id)
      for (const id of teachersOf(s, c)) teachers.add(id)
    }
    const sum = (kind: "s" | "f", ids: Set<string>) =>
      [...ids].reduce((n, id) => n + Array.from({ length: this.days }, (_, d) => Board.gaps(this.dayOf(kind, id, d, ""))).reduce((a, b) => a + b, 0), 0)
    return { classes: sum("s", sections), teachers: sum("f", teachers) }
  }

  /**
   * Places missing classes, tightest first. First without touching anything; with
   * `allowMoves` a class that has no free place may also swap or push others aside.
   * `linkedOnly` leaves ordinary classes to the solver.
   * Returns how many periods still have no place and how many other classes moved.
   */
  placeMissing(newId: () => string, allowMoves: boolean, linkedOnly = false): { placed: number; left: number; moved: number } {
    const queue = this.missing().filter((m) => !linkedOnly || this.courses.get(m.course)!.link).flatMap((m) => Array.from({ length: m.count }, () => m))
    let placed = 0
    let left = 0
    const before = new Map(this.slots)
    const waiting = queue.map((m) => {
      const c = this.courses.get(m.course)!
      return { id: newId(), course: m.course, facultyId: c.facultyId, roomId: "", day: 0, start: 1, length: m.length } as EditorSlot
    })
    const freedom = new Map(waiting.map((s) => [s.course, 0]))
    for (const s of waiting) {
      if (freedom.get(s.course)) continue
      let n = 0
      for (let d = 0; d < this.days; d++) for (let p = 1; p <= this.periods; p++) if (this.timeBlockers({ ...s, day: d, start: p }).length === 0) n++
      freedom.set(s.course, n)
    }
    const linked = (s: EditorSlot) => Number(!!this.courses.get(s.course)!.link)
    waiting.sort((a, b) => linked(b) - linked(a) || b.length - a.length || freedom.get(a.course)! - freedom.get(b.course)!)
    for (const s of waiting) {
      const free = this.bestFree(s)
      if (free) {
        this.add(free)
        placed += s.length
        continue
      }
      const shift = allowMoves ? [...this.targets(s).values()].filter((t) => t.kind === "shift").sort((a, b) => a.penalty - b.penalty)[0] : undefined
      if (shift) {
        for (const x of shift.slots) this.add(x)
        placed += s.length
      } else {
        left += s.length
      }
    }
    const moved = [...before.values()].filter((b) => {
      const now = this.slots.get(b.id)!
      return now.day !== b.day || now.start !== b.start
    }).length
    return { placed, left, moved }
  }
}

// --- conversions and comparison ---------------------------------------------

export function toTimetableSlots(slots: Iterable<EditorSlot>, courses: Map<string, EditorCourse>): TimetableSlot[] {
  return [...slots].flatMap((s) => {
    const c = courses.get(s.course)
    if (!c) return []
    if (c.link) return activityRows(c.link, s.day, s.start, roomsOf(s))
    return [{ sectionId: c.sectionId, subjectId: c.subjectId, facultyId: s.facultyId, classroomId: s.roomId, day: s.day, startPeriod: s.start, endPeriod: s.start + s.length - 1 }]
  })
}

/** Plain-language list of what differs between two versions, matched class by class */
export function describeChanges(before: EditorSlot[], after: EditorSlot[], board: Board): string[] {
  const out: string[] = []
  const now = new Map(after.map((s) => [s.id, s]))
  const name = (s: EditorSlot) => {
    const c = board.courses.get(s.course)
    return c ? `${c.subjectCode} · ${c.sectionName}` : "Class"
  }
  for (const b of before) {
    const a = now.get(b.id)
    now.delete(b.id)
    if (!a) {
      out.push(`${name(b)}: taken off ${placeLabel(b.day, b.start, b.length)}`)
      continue
    }
    const parts: string[] = []
    if (a.day !== b.day || a.start !== b.start) parts.push(`${placeLabel(b.day, b.start, b.length)} → ${placeLabel(a.day, a.start, a.length)}`)
    if (a.facultyId !== b.facultyId) parts.push(`${board.teacherName(b.facultyId)} → ${board.teacherName(a.facultyId)}`)
    const rooms = (s: EditorSlot) => roomsOf(s).map(board.roomName).join(", ")
    if (rooms(a) !== rooms(b)) parts.push(`${rooms(b)} → ${rooms(a)}`)
    if (parts.length > 0) out.push(`${name(a)}: ${parts.join(", ")}`)
  }
  for (const a of now.values()) out.push(`${name(a)}: placed at ${placeLabel(a.day, a.start, a.length)}`)
  return out
}

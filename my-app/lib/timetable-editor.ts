// Rules and suggestions behind the drag-and-drop editor. No React and no database here, so
// the same code runs in the browser while a class is dragged, on the server when the edit is
// saved, and in tests (npm test).
//
// A drop is never just "refused": for every cell the editor knows whether the class fits,
// would swap with another class, would push another class to a free place, or is blocked - and
// in plain words why.

import { HARD_RULES, respectsCalendarRules } from "../supabase/functions/_shared/constraints.ts"
import type { ClassroomOption, DayOfWeek, Period, TimetableSlot } from "../supabase/functions/_shared/scheduling-types.ts"
import { DAYS_PER_WEEK, PERIODS_PER_DAY, slotKey } from "../supabase/functions/_shared/scheduling-types.ts"

export interface EditorCourse {
  /** "sectionId|subjectId" */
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
}

/** A class that still needs a time */
export interface MissingClass {
  course: string
  length: number
  count: number
}

export interface Blocker {
  kind: "calendar" | "section" | "teacher" | "elsewhere" | "availability" | "daily-limit" | "room"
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

const DAY_SHORT = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
export const placeLabel = (day: number, start: number, length = 1) =>
  `${DAY_SHORT[day]} P${start}${length > 1 ? `–${start + length - 1}` : ""}`

const MAX_PUSHED_CLASSES = 3

export class Board {
  readonly slots = new Map<string, EditorSlot>()
  readonly courses: Map<string, EditorCourse>
  private rooms: Map<string, ClassroomOption>
  private faculty: Map<string, { code: string; name: string }>
  private available = new Map<string, Set<string>>()
  /** "kind|id|day-period" -> ids of the classes there */
  private at = new Map<string, string[]>()

  constructor(readonly problem: EditorProblem, slots: Iterable<EditorSlot>) {
    this.courses = new Map(problem.courses.map((c) => [c.key, c]))
    this.rooms = new Map(problem.rooms.map((r) => [r.id, r]))
    this.faculty = new Map(problem.faculty.map((f) => [f.id, f]))
    for (const [id, keys] of Object.entries(problem.availability)) this.available.set(id, new Set(keys))
    for (const s of slots) this.add(s)
  }

  // --- occupancy -----------------------------------------------------------

  private keysOf(s: EditorSlot): string[] {
    const section = this.courses.get(s.course)?.sectionId
    const keys: string[] = []
    for (let p = s.start; p < s.start + s.length; p++) {
      const cell = slotKey(s.day, p)
      keys.push(`s|${section}|${cell}`, `f|${s.facultyId}|${cell}`, `r|${s.roomId}|${cell}`)
    }
    return keys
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

  // --- rules ---------------------------------------------------------------

  private roomFits(c: EditorCourse, r: ClassroomOption): boolean {
    return r.roomType === c.type && r.capacity >= Math.floor(c.students * HARD_RULES.ROOM_CAPACITY_TOLERANCE)
  }

  private roomFree(s: EditorSlot, roomId: string): boolean {
    for (let p = s.start; p < s.start + s.length; p++) {
      const cell = slotKey(s.day, p)
      if (this.problem.busyRooms[roomId]?.[cell] || this.others("r", roomId, cell, s.id).length > 0) return false
    }
    return true
  }

  private calendarOk(s: EditorSlot, c: EditorCourse): boolean {
    const slot = { day: s.day, startPeriod: s.start, endPeriod: s.start + s.length - 1 } as unknown as TimetableSlot
    return respectsCalendarRules(slot, c.yearLevel)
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
    if (!this.calendarOk(s, c)) {
      const crossesLunch = s.start <= HARD_RULES.LUNCH_AFTER_PERIOD && s.start + s.length - 1 > HARD_RULES.LUNCH_AFTER_PERIOD
      const text =
        s.start + s.length - 1 > PERIODS_PER_DAY
          ? `Needs ${s.length} periods in a row; the day ends first`
          : crossesLunch
            ? "Would run through the lunch break"
            : "Saturday afternoon is for first-year classes only"
      return [{ kind: "calendar", text }]
    }
    const out: Blocker[] = []
    const seen = new Set<string>()
    const push = (b: Blocker) => {
      if (!seen.has(b.text)) out.push(b)
      seen.add(b.text)
    }
    const teacher = this.teacherName(s.facultyId)
    const available = this.available.get(s.facultyId)
    for (let p = s.start; p < s.start + s.length; p++) {
      const cell = slotKey(s.day, p)
      for (const id of this.others("s", c.sectionId, cell, s.id)) push({ kind: "section", slotId: id, text: `${c.sectionName} already has ${this.describe(id)}` })
      for (const id of this.others("f", s.facultyId, cell, s.id)) push({ kind: "teacher", slotId: id, text: `${teacher} is teaching ${this.describe(id)}` })
      const elsewhere = this.problem.busyFaculty[s.facultyId]?.[cell]
      if (elsewhere) push({ kind: "elsewhere", text: `${teacher} is teaching ${elsewhere}` })
      if (available && !available.has(cell)) push({ kind: "availability", text: `${teacher} is not available at this time` })
    }
    if (c.type === "theory" && this.sameDayPeriods(s) + s.length > HARD_RULES.MAX_THEORY_PERIODS_PER_DAY_PER_SUBJECT) {
      push({ kind: "daily-limit", text: `${c.sectionName} already has ${c.subjectCode} twice that day` })
    }
    return out
  }

  roomBlocker(s: EditorSlot, roomId: string = s.roomId): Blocker | null {
    const c = this.courses.get(s.course)
    const r = this.rooms.get(roomId)
    if (!c || !r) return { kind: "room", text: "No room chosen" }
    if (r.roomType !== c.type) return { kind: "room", text: `${r.name} is a ${r.roomType === "lab" ? "lab" : "classroom"}, not a ${c.type === "lab" ? "lab" : "classroom"}` }
    if (!this.roomFits(c, r)) return { kind: "room", text: `${r.name} has ${r.capacity} seats for ${c.students} students` }
    for (let p = s.start; p < s.start + s.length; p++) {
      const cell = slotKey(s.day, p)
      const elsewhere = this.problem.busyRooms[roomId]?.[cell]
      if (elsewhere) return { kind: "room", text: `${r.name} is used by ${elsewhere}` }
      const other = this.others("r", roomId, cell, s.id)[0]
      if (other) return { kind: "room", slotId: other, text: `${r.name} is used by ${this.describe(other)}` }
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
    for (let p = 1; p <= PERIODS_PER_DAY; p++) {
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
    const section = this.effect("s", c.sectionId, s)
    const teacher = this.effect("f", s.facultyId, s)
    const repeat = c.type === "theory" && this.sameDayPeriods(s) > 0
    const late = s.start + s.length - 1 >= 7
    const notes: string[] = []
    if (section.gaps < 0) notes.push(`Closes a gap for ${c.sectionName}`)
    if (section.gaps > 0) notes.push(`Leaves ${c.sectionName} ${section.gaps} idle`)
    if (teacher.gaps < 0) notes.push("Closes a gap for the teacher")
    if (teacher.gaps > 0) notes.push(`Teacher waits ${teacher.gaps}`)
    if (teacher.newDay) notes.push("Extra day for the teacher")
    if (repeat) notes.push("Second time that day")
    if (late) notes.push("Late in the day")
    if (notes.length === 0) notes.push("No new gaps")
    const penalty = 4 * section.gaps + 2 * teacher.gaps + (teacher.newDay ? 2 : 0) + (repeat ? 3 : 0) + (late ? 2 : 0) + s.start * 0.1
    return { penalty, notes }
  }

  // --- what happens if a class is dropped somewhere ------------------------

  /** Best place that needs no other class to move, or null */
  private bestFree(s: EditorSlot, avoid?: EditorSlot): EditorSlot | null {
    let best: EditorSlot | null = null
    let bestPenalty = Infinity
    for (let day = 0; day < DAYS_PER_WEEK; day++) {
      for (let start = 1; start + s.length - 1 <= PERIODS_PER_DAY; start++) {
        if (avoid && avoid.day === day && avoid.start === start) continue
        const moved = { ...s, day, start }
        if (this.timeBlockers(moved).length > 0) continue
        const placed = this.withRoom(moved)
        if (!placed) continue
        const penalty = this.rate(placed).penalty + (placed.roomId === s.roomId ? 0 : 1)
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
    const fixed = blockers.filter((b) => !b.slotId)
    if (fixed.length > 0) return result("blocked", fixed.map((b) => b.text))

    const inTheWay = [...new Set(blockers.map((b) => b.slotId!))]
    if (inTheWay.length === 0) {
      const placed = this.withRoom(wanted)
      if (!placed) return result("blocked", [this.noRoomText(wanted)])
      const { penalty, notes } = this.rate(placed)
      const roomChanged = dragged.roomId !== "" && placed.roomId !== dragged.roomId
      return result("free", roomChanged ? [...notes, `Room changes to ${this.roomName(placed.roomId)}`] : notes, [placed], penalty + (roomChanged ? 1 : 0))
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
      return old && old.roomId !== "" && old.roomId !== s.roomId ? [`${this.label(s)} uses ${this.roomName(s.roomId)}`] : []
    })
  }

  private noRoomText(s: EditorSlot): string {
    const c = this.courses.get(s.course)!
    const fitting = [...this.rooms.values()].filter((r) => this.roomFits(c, r)).length
    return fitting === 0 ? `No ${c.type === "lab" ? "lab" : "classroom"} is big enough for ${c.students} students` : `All ${fitting} suitable ${c.type === "lab" ? "labs" : "rooms"} are in use`
  }

  /** Every start in the week, keyed "day-period" */
  targets(dragged: EditorSlot): Map<string, Target> {
    const out = new Map<string, Target>()
    for (let day = 0; day < DAYS_PER_WEEK; day++) {
      for (let p = 1; p <= PERIODS_PER_DAY; p++) out.set(slotKey(day, p), this.target(dragged, day, p))
    }
    return out
  }

  // --- choices for one class ----------------------------------------------

  roomOptions(s: EditorSlot): { id: string; name: string; capacity: number; blocker: string | null }[] {
    const c = this.courses.get(s.course)
    return [...this.rooms.values()]
      .filter((r) => c && r.roomType === c.type)
      .map((r) => ({ id: r.id, name: r.name, capacity: r.capacity, blocker: this.roomBlocker(s, r.id)?.text ?? null }))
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
          const b = this.timeBlockers({ ...s, facultyId: id }).find((x) => x.kind === "teacher" || x.kind === "elsewhere" || x.kind === "availability")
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
      return c.type === "lab" ? [{ course: c.key, length: left, count: 1 }] : [{ course: c.key, length: 1, count: left }]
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
      sections.add(this.courses.get(s.course)?.sectionId ?? "")
      teachers.add(s.facultyId)
    }
    const sum = (kind: "s" | "f", ids: Set<string>) =>
      [...ids].reduce((n, id) => n + Array.from({ length: DAYS_PER_WEEK }, (_, d) => Board.gaps(this.dayOf(kind, id, d, ""))).reduce((a, b) => a + b, 0), 0)
    return { classes: sum("s", sections), teachers: sum("f", teachers) }
  }

  /**
   * Places missing classes, tightest first. First without touching anything; with
   * `allowMoves` a class that has no free place may also swap or push others aside.
   * Returns how many periods still have no place and how many other classes moved.
   */
  placeMissing(newId: () => string, allowMoves: boolean): { placed: number; left: number; moved: number } {
    const queue = this.missing().flatMap((m) => Array.from({ length: m.count }, () => m))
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
      for (let d = 0; d < DAYS_PER_WEEK; d++) for (let p = 1; p <= PERIODS_PER_DAY; p++) if (this.timeBlockers({ ...s, day: d, start: p }).length === 0) n++
      freedom.set(s.course, n)
    }
    waiting.sort((a, b) => b.length - a.length || freedom.get(a.course)! - freedom.get(b.course)!)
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
    return [{ sectionId: c.sectionId, subjectId: c.subjectId, facultyId: s.facultyId, classroomId: s.roomId, day: s.day as DayOfWeek, startPeriod: s.start as Period, endPeriod: (s.start + s.length - 1) as Period }]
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
    if (a.roomId !== b.roomId) parts.push(`${board.roomName(b.roomId)} → ${board.roomName(a.roomId)}`)
    if (parts.length > 0) out.push(`${name(a)}: ${parts.join(", ")}`)
  }
  for (const a of now.values()) out.push(`${name(a)}: placed at ${placeLabel(a.day, a.start, a.length)}`)
  return out
}

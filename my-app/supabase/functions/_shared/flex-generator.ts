// Base generator for colleges with their own week, rules or linked classes.
//
// The original generator (base-generator.ts) is written around the fixed 6 x 8 calendar and is
// kept unchanged for colleges that use it, so earlier results stay reproducible. This one
// makes no assumption about the calendar: everything goes through FeasibilityGrid.
//
// Squeaky-wheel construction: place classes hardest first at their best-scoring time; when one
// does not fit, move the class in its way; what still fails is tried earlier in the next pass.

import { FeasibilityGrid, SchedulingContext, teacherLimits } from "./constraints.ts"
import { CourseAssignment, courseKey, createRng, sessionLength, slotKey, slotPeriods, TimetableSlot } from "./scheduling-types.ts"
import { calendarProblem, dayCount, lastPeriod, periodCount } from "./week.ts"

interface Piece {
  course: CourseAssignment
  length: number
}

export interface FlexResult {
  slots: TimetableSlot[]
  /** Periods that did not fit, per course */
  missing: { course: CourseAssignment; periods: number }[]
}

const keyOf = (c: CourseAssignment) => courseKey(c.sectionId, c.subjectId)

/** Adds everything still missing from `given`; those classes themselves are never moved */
export function completeSchedule(ctx: SchedulingContext, given: TimetableSlot[], opts: { seed: number; budgetMs: number }): FlexResult {
  const rng = createRng(opts.seed)
  const deadline = Date.now() + opts.budgetMs
  const have = new Map<string, number>()
  for (const s of given) {
    const ck = courseKey(s.sectionId, s.subjectId)
    have.set(ck, (have.get(ck) || 0) + slotPeriods(s))
  }
  const pieces: Piece[] = []
  for (const course of ctx.courses) {
    const length = sessionLength(course)
    const missing = course.periodsPerWeek - (have.get(keyOf(course)) || 0)
    for (let i = 0; i < Math.floor(missing / length); i++) pieces.push({ course, length })
  }

  const anyRoom = { theory: "", lab: "" }
  for (const r of ctx.rooms.values()) anyRoom[r.roomType] ||= r.id
  const at = (p: Piece, day: number, start: number): TimetableSlot => ({
    sectionId: p.course.sectionId, subjectId: p.course.subjectId, facultyId: p.course.facultyId, classroomId: anyRoom[p.course.subjectType],
    day, startPeriod: start, endPeriod: start + p.length - 1,
  })

  // Places each course may use when only the given classes are there, and how tight that is
  const teacherLoad = new Map<string, number>()
  const sectionLoad = new Map<string, number>()
  for (const { course, length } of pieces) {
    teacherLoad.set(course.facultyId, (teacherLoad.get(course.facultyId) || 0) + length)
    sectionLoad.set(course.sectionId, (sectionLoad.get(course.sectionId) || 0) + length)
  }
  const bare = new FeasibilityGrid(ctx)
  for (const s of given) bare.add(s)
  const places = new Map<string, TimetableSlot[]>()
  const tight = new Map<string, number>()
  for (const p of pieces) {
    const ck = keyOf(p.course)
    if (places.has(ck)) continue
    const open: TimetableSlot[] = []
    for (let day = 0; day < dayCount(ctx.week); day++) {
      for (let start = 1; start + p.length - 1 <= periodCount(ctx.week); start++) {
        if (!calendarProblem(ctx.week, day, start, start + p.length - 1, p.course.yearLevel) && bare.timeFree(at(p, day, start))) open.push(at(p, day, start))
      }
    }
    places.set(ck, open)
    const share = (load: number | undefined) => (load || 0) / Math.max(1, open.length)
    tight.set(ck, (p.course.subjectType === "lab" ? 4 : 0) + 4 * share(teacherLoad.get(p.course.facultyId)) + 2 * share(sectionLoad.get(p.course.sectionId)))
  }

  const blame = new Map<string, number>()
  let best: FlexResult | null = null
  let bestMissing = Infinity

  for (let pass = 0; pass === 0 || (bestMissing > 0 && Date.now() < deadline); pass++) {
    const noise = pass === 0 ? 1 : 3
    const grid = new FeasibilityGrid(ctx)
    const placed = new Set<TimetableSlot>() // classes of this run, free to move
    const byDay = new Map<string, Set<TimetableSlot>>() // "s|id|day" and "f|id|day", for scoring
    const note = (s: TimetableSlot, add: boolean) => {
      for (const k of [`s|${s.sectionId}|${s.day}`, `f|${s.facultyId}|${s.day}`]) {
        if (!byDay.has(k)) byDay.set(k, new Set())
        if (add) byDay.get(k)!.add(s)
        else byDay.get(k)!.delete(s)
      }
    }
    for (const s of given) grid.add(s)
    for (const s of given.concat(ctx.fixed)) note(s, true)
    const add = (s: TimetableSlot) => {
      grid.add(s)
      placed.add(s)
      note(s, true)
    }
    const take = (s: TimetableSlot) => {
      grid.remove(s)
      placed.delete(s)
      note(s, false)
    }

    const score = (s: TimetableSlot): number => {
      const part = (k: string) => {
        const day = byDay.get(`${k}|${s.day}`)
        if (!day || day.size === 0) return { gap: 2, load: 0 }
        let near = Infinity
        let load = 0
        for (const o of day) {
          near = Math.min(near, o.startPeriod > s.endPeriod ? o.startPeriod - s.endPeriod - 1 : s.startPeriod - o.endPeriod - 1)
          load += slotPeriods(o)
        }
        return { gap: near <= 0 ? 0 : 1 + near, load }
      }
      const section = part(`s|${s.sectionId}`)
      const teacher = part(`f|${s.facultyId}`)
      let extra = 0
      for (const o of byDay.get(`s|${s.sectionId}|${s.day}`) ?? []) if (o.subjectId === s.subjectId) extra += 4
      const avoid = ctx.avoid.get(s.facultyId)
      if (avoid) for (let q = s.startPeriod; q <= s.endPeriod; q++) if (avoid.has(slotKey(s.day, q))) extra += 5
      return 1.5 * section.gap + teacher.gap + 0.6 * section.load + 0.4 * teacher.load + 0.35 * s.startPeriod + extra + rng() * noise
    }

    const put = (s: TimetableSlot): TimetableSlot | null => {
      const room = grid.roomsFor(s)[0]
      if (!room) return null
      const own = { ...s, classroomId: room }
      add(own)
      return own
    }
    const overlaps = (a: TimetableSlot, b: TimetableSlot) => a.day === b.day && a.startPeriod <= b.endPeriod && b.startPeriod <= a.endPeriod
    const putBest = (ck: string, avoid?: TimetableSlot): TimetableSlot | null => {
      const open = (places.get(ck) ?? []).filter((s) => !(avoid && overlaps(s, avoid)) && grid.timeFree(s)).map((s) => ({ s, v: score(s) })).sort((a, b) => a.v - b.v)
      for (const { s } of open) {
        const own = put(s)
        if (own) return own
      }
      return null
    }
    /** Frees a place by moving the class (or two) in the way to their next best place */
    const eject = (ck: string, type: string): boolean => {
      const wanted = (places.get(ck) ?? []).map((s) => ({ s, v: rng() })).sort((a, b) => a.v - b.v)
      for (const { s } of wanted) {
        const inWay = [...placed].filter((o) => (o.sectionId === s.sectionId || o.facultyId === s.facultyId) && overlaps(o, s))
        let options: TimetableSlot[][] = inWay.length > 2 ? [] : [inWay]
        if (inWay.length === 0) {
          // Nobody is in the way: it is the room, or a limit the teacher reaches that day
          const { perDay, inRow } = teacherLimits(ctx, s.facultyId)
          options = [...placed]
            .filter((o) => o.day === s.day && ((overlaps(o, s) && ctx.rooms.get(o.classroomId)?.roomType === type) || ((perDay > 0 || inRow > 0) && o.facultyId === s.facultyId)))
            .slice(0, 6)
            .map((o) => [o])
        }
        for (const group of options) {
          for (const o of group) take(o)
          const own = put(s)
          if (own) {
            const moved: TimetableSlot[] = []
            for (const o of group) {
              const m = putBest(courseKey(o.sectionId, o.subjectId), s)
              if (!m) break
              moved.push(m)
            }
            if (moved.length === group.length) return true
            for (const m of moved) take(m)
            take(own)
          }
          for (const o of group) add(o)
        }
      }
      return false
    }

    const order = pieces
      .map((p) => ({ p, rank: tight.get(keyOf(p.course))! + (blame.get(keyOf(p.course)) || 0) + rng() * (pass === 0 ? 0.2 : 1) }))
      .sort((a, b) => b.rank - a.rank)
    const failed = new Map<string, number>()
    for (const { p } of order) {
      const ck = keyOf(p.course)
      let ok = !!putBest(ck) || eject(ck, p.course.subjectType)
      if (!ok && ctx.occupancy.roomCaps) {
        // Use the rooms kept for other departments before giving up
        grid.borrowReserve = true
        ok = !!putBest(ck) || eject(ck, p.course.subjectType)
        grid.borrowReserve = false
      }
      if (ok) continue
      failed.set(ck, (failed.get(ck) || 0) + p.length)
      blame.set(ck, (blame.get(ck) || 0) + 3)
    }
    const missing = [...failed.values()].reduce((a, b) => a + b, 0)
    if (missing < bestMissing) {
      bestMissing = missing
      best = { slots: given.concat([...placed]), missing: [...failed].map(([ck, periods]) => ({ course: ctx.courseByKey.get(ck)!, periods })) }
    }
  }
  return best!
}

const lost = (r: FlexResult) => r.missing.reduce((n, m) => n + m.periods, 0)

/** Several different starting timetables for NSGA-II; only those with the fewest missing periods */
export function flexSeeds(ctx: SchedulingContext, count: number, budgetMs: number): FlexResult[] {
  const out: FlexResult[] = []
  const deadline = Date.now() + budgetMs
  for (let i = 0; i < count; i++) {
    const left = deadline - Date.now()
    if (i > 0 && left <= 0) break
    out.push(completeSchedule(ctx, [], { seed: 11 + i * 101, budgetMs: left / (count - i) }))
  }
  const least = Math.min(...out.map(lost))
  return out.filter((r) => lost(r) === least)
}

/** Why a course does not fit, for the message after a failed generation */
export function explainMissing(ctx: SchedulingContext, course: CourseAssignment): string {
  const days = dayCount(ctx.week)
  let week = 0
  for (let d = 0; d < days; d++) week += lastPeriod(ctx.week, d, course.yearLevel)
  const linked = new Set<string>()
  for (const s of ctx.fixed) if (s.sectionId === course.sectionId) for (let q = s.startPeriod; q <= s.endPeriod; q++) linked.add(slotKey(s.day, q))
  const need = ctx.courses.filter((c) => c.sectionId === course.sectionId).reduce((n, c) => n + c.periodsPerWeek, 0) + linked.size
  if (need > week) return `${course.sectionName} needs ${need} periods but its week has ${week}`
  const teaching = ctx.courses.filter((c) => c.facultyId === course.facultyId).reduce((n, c) => n + c.periodsPerWeek, 0)
  const declared = ctx.facultyAvailable.get(course.facultyId)
  if (declared && teaching > declared.size) return `${course.facultyCode} is available for ${declared.size} periods but has ${teaching} to teach`
  const { perDay } = teacherLimits(ctx, course.facultyId)
  if (perDay && teaching > perDay * days) return `${course.facultyCode} may teach ${perDay} periods a day but has ${teaching} a week`
  const room = course.subjectType === "lab" ? "lab" : "classroom"
  const seats = Math.floor(course.studentCount * ctx.week.rules.seats)
  if (![...ctx.rooms.values()].some((r) => r.roomType === course.subjectType && r.capacity >= seats)) return `No ${room} has ${seats} seats`
  return `No time is left when ${course.sectionName}, ${course.facultyCode} and a ${room} are all free`
}

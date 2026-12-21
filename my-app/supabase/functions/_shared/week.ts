// The college week: which days and periods exist, when they start, where the breaks are, and
// the rules a college may set itself. Used by the edge functions, the app server, the editor
// in the browser and the tests, so every part of the product agrees on the same week.
//
// A college that has saved nothing uses DEFAULT_WEEK, the original fixed calendar.

export interface WeekPeriod {
  /** 24-hour "HH:MM" */
  start: string
  end: string
}

export interface WeekBreak {
  /** The break comes after this period */
  after: number
  name: string
  /** Labs and double periods may not run through it (lunch yes, a short tea break maybe not) */
  splits: boolean
}

export interface WeekRules {
  /** Most periods of one theory subject for one class on one day */
  subjectPerDay: number
  /** Most teaching periods a day for any teacher; 0 = no limit */
  teacherPerDay: number
  /** Most teaching periods in a row for any teacher; 0 = no limit */
  teacherInRow: number
  /** Share of a class that must have a seat (0.85 = 85%) */
  seats: number
  /** Periods of a new lab subject */
  labPeriods: number
}

export interface Week {
  /** Last period on each day, Monday first; 0 = no classes that day */
  days: number[]
  /** Year levels that may use the longer day on `lateDays` */
  lateYears: number[]
  /** Last period for those year levels, per day (same as `days` when there is no exception) */
  lateDays: number[]
  periods: WeekPeriod[]
  breaks: WeekBreak[]
  rules: WeekRules
}

export const WEEK_DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]
export const WEEK_DAY_CODES = WEEK_DAYS.map((d) => d.slice(0, 3))
export const MAX_PERIODS = 12

export const DEFAULT_WEEK: Week = {
  days: [8, 8, 8, 8, 8, 4, 0],
  lateYears: [1],
  lateDays: [8, 8, 8, 8, 8, 8, 0],
  periods: [
    { start: "09:00", end: "09:45" },
    { start: "09:45", end: "10:30" },
    { start: "10:30", end: "11:15" },
    { start: "11:15", end: "12:00" },
    { start: "13:30", end: "14:15" },
    { start: "14:15", end: "15:00" },
    { start: "15:00", end: "15:45" },
    { start: "15:45", end: "16:30" },
  ],
  breaks: [{ after: 4, name: "Lunch", splits: true }],
  rules: { subjectPerDay: 2, teacherPerDay: 0, teacherInRow: 0, seats: 0.85, labPeriods: 3 },
}

/** Days up to the last one with classes; the grid is this many rows */
export function dayCount(w: Week): number {
  let n = 0
  for (let d = 0; d < 7; d++) if (Math.max(w.days[d] || 0, w.lateDays[d] || 0) > 0) n = d + 1
  return n
}

export const periodCount = (w: Week): number => w.periods.length
export const openDays = (w: Week): number[] => WEEK_DAYS.flatMap((_, d) => (Math.max(w.days[d] || 0, w.lateDays[d] || 0) > 0 ? [d] : []))

/** Last usable period of a day for a year level (0 = closed) */
export function lastPeriod(w: Week, day: number, yearLevel: number): number {
  return (w.lateYears.includes(yearLevel) ? Math.max(w.days[day] || 0, w.lateDays[day] || 0) : w.days[day]) || 0
}

/** True if periods start..end run through a break that may not be crossed */
export function crossesBreak(w: Week, start: number, end: number): WeekBreak | undefined {
  return w.breaks.find((b) => b.splits && start <= b.after && end > b.after)
}

/** The half of the day before the main break counts as the morning */
export function morningEnd(w: Week): number {
  return w.breaks.find((b) => b.splits)?.after ?? Math.ceil(w.periods.length / 2)
}

/** Why a block cannot be there by the calendar alone, or null */
export function calendarProblem(w: Week, day: number, start: number, end: number, yearLevel: number): string | null {
  if (day < 0 || day > 6 || start < 1 || end < start) return "Not a valid time"
  const last = lastPeriod(w, day, yearLevel)
  if (last === 0) return `No classes on ${WEEK_DAYS[day]}`
  const full = Math.max(w.days[day] || 0, w.lateDays[day] || 0)
  if (end > full) return start > full ? `${WEEK_DAYS[day]} ends after P${full}` : `Needs ${end - start + 1} periods in a row; the day ends first`
  if (end > last) return `Only year ${w.lateYears.join(", ")} has classes after P${last} on ${WEEK_DAYS[day]}`
  const b = crossesBreak(w, start, end)
  return b ? `Would run through ${b.name.toLowerCase() === "lunch" ? "the lunch break" : `the break "${b.name}"`}` : null
}

const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3))

/** Period timings for display: 9:00, 1:30 (12-hour, like the printed timetable) */
export const clock12 = (t: string): string => {
  const h = Number(t.slice(0, 2))
  return `${h % 12 || 12}:${t.slice(3)}`
}

export const isDefaultWeek = (w: Week): boolean => JSON.stringify(normal(w)) === JSON.stringify(normal(DEFAULT_WEEK))
// Field order must not matter when a saved week is compared with the default
const normal = (w: Week) => [
  w.days, [...w.lateYears].sort(), w.lateDays, w.periods.map((p) => [p.start, p.end]), w.breaks.map((b) => [b.after, b.splits]),
  [w.rules.subjectPerDay, w.rules.teacherPerDay, w.rules.teacherInRow, w.rules.seats, w.rules.labPeriods],
]

const int = (v: unknown, lo: number, hi: number): number | null => (typeof v === "number" && Number.isInteger(v) && v >= lo && v <= hi ? v : null)

/** Checks a week from a form or the database. Returns the cleaned week or what is wrong with it. */
export function parseWeek(value: unknown): { week: Week } | { message: string } {
  // deno-lint-ignore no-explicit-any
  const v = value as any
  if (!v || typeof v !== "object") return { message: "No timings given" }
  if (!Array.isArray(v.periods) || v.periods.length < 1 || v.periods.length > MAX_PERIODS) return { message: `Use 1 to ${MAX_PERIODS} periods a day` }
  const periods: WeekPeriod[] = []
  for (const [i, p] of v.periods.entries()) {
    if (![p?.start, p?.end].every((t) => typeof t === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(t))) return { message: `Period ${i + 1} needs a start and an end time` }
    if (minutes(p.end) <= minutes(p.start)) return { message: `Period ${i + 1} ends before it starts` }
    if (i > 0 && minutes(p.start) < minutes(periods[i - 1].end)) return { message: `Period ${i + 1} starts before period ${i} ends` }
    periods.push({ start: p.start, end: p.end })
  }
  const n = periods.length
  const row = (x: unknown): number[] | null => (Array.isArray(x) && x.length === 7 && x.every((d) => int(d, 0, n) !== null) ? (x as number[]) : null)
  const days = row(v.days)
  const late = row(v.lateDays)
  if (!days || !late) return { message: "Choose how long each day is" }
  if (Math.max(...days, ...late) === 0) return { message: "At least one day needs classes" }
  const lateYears = Array.isArray(v.lateYears) ? [...new Set((v.lateYears as unknown[]).filter((y): y is number => int(y, 1, 6) !== null))].sort() : []
  const lateDays = late.map((l, d) => (lateYears.length > 0 ? Math.max(l, days[d]) : days[d]))
  const breaks: WeekBreak[] = []
  for (const b of Array.isArray(v.breaks) ? v.breaks : []) {
    const after = int(b?.after, 1, Math.max(1, n - 1))
    if (after === null || after >= n) continue // a break after the last period means nothing
    if (breaks.some((x) => x.after === after)) return { message: `There are two breaks after period ${after}` }
    breaks.push({ after, name: String(b.name || "Break").slice(0, 30), splits: b.splits !== false })
  }
  breaks.sort((a, b) => a.after - b.after)
  const r = v.rules || {}
  const rules: WeekRules = {
    subjectPerDay: int(r.subjectPerDay, 1, n) ?? Math.min(2, n),
    teacherPerDay: int(r.teacherPerDay, 0, MAX_PERIODS) ?? 0,
    teacherInRow: int(r.teacherInRow, 0, MAX_PERIODS) ?? 0,
    seats: typeof r.seats === "number" && r.seats >= 0.1 && r.seats <= 1 ? r.seats : 0.85,
    labPeriods: int(r.labPeriods, 1, n) ?? Math.min(3, n),
  }
  return { week: { days, lateYears, lateDays, periods, breaks, rules } }
}

/** A stored week, or the default when the college has not saved one */
export function weekOrDefault(value: unknown): Week {
  const parsed = value ? parseWeek(value) : null
  return parsed && "week" in parsed ? parsed.week : DEFAULT_WEEK
}

/** A teacher's teaching periods on one day against the college's limits. Returns the rule broken, or null */
export function teacherDayProblem(w: Week, used: (p: number) => boolean, perDay: number, inRow: number): "day" | "row" | null {
  let total = 0
  let run = 0
  for (let p = 1; p <= w.periods.length; p++) {
    if (w.breaks.some((b) => b.splits && b.after === p - 1)) run = 0
    if (used(p)) {
      total++
      run++
      if (inRow > 0 && run > inRow) return "row"
    } else run = 0
  }
  return perDay > 0 && total > perDay ? "day" : null
}

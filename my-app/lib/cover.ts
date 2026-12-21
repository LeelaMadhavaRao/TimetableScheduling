// Who can take a class when its teacher is away. Suggestions are ranked by a fixed, visible
// rule instead of a hidden score, so the department can explain every choice.

export interface CoverClass {
  sectionId: string
  subjectId: string
  facultyId: string
  classroomId: string
  day: number
  startPeriod: number
  endPeriod: number
  /** Lab batch or combined class: rows of one link happen together */
  linkId?: string | null
  batch?: string | null
}

export interface CoverTeacher {
  id: string
  name: string
  code: string
  departmentId: string | null
}

export interface CoverSuggestion {
  facultyId: string
  name: string
  code: string
  teachesSubject: boolean
  knowsClass: boolean
  sameDepartment: boolean
  periodsThatDay: number
  coversThisWeek: number
  /** Reasons in display order */
  reasons: string[]
}

export interface CoverInput {
  cls: CoverClass
  departmentId: string
  teachers: CoverTeacher[]
  /** Published classes of the whole college */
  published: CoverClass[]
  /** subjectId -> teachers mapped to it */
  subjectTeachers: Map<string, Set<string>>
  /** teacher -> "day-period"; no entry = available all week */
  availability: Map<string, Set<string>>
  /** "teacher|period" pairs already away or already covering on that date */
  taken: Set<string>
  coversThisWeek: Map<string, number>
  /** Teachers with their own daily limit */
  maxPerDay?: Map<string, number>
}

/** Most periods a teacher should have on one day including the cover */
export const MAX_PERIODS_PER_DAY_WITH_COVER = 6

export function rankCovers(input: CoverInput): CoverSuggestion[] {
  const { cls } = input
  const periods = Array.from({ length: cls.endPeriod - cls.startPeriod + 1 }, (_, i) => cls.startPeriod + i)
  const load = new Map<string, number>()
  const busy = new Set<string>()
  const knows = new Set<string>()
  for (const c of input.published) {
    if (c.sectionId === cls.sectionId) knows.add(c.facultyId)
    if (c.day !== cls.day) continue
    for (let p = c.startPeriod; p <= c.endPeriod; p++) {
      // A combined class has one row per section but is taught once
      if (!busy.has(`${c.facultyId}|${p}`)) load.set(c.facultyId, (load.get(c.facultyId) || 0) + 1)
      busy.add(`${c.facultyId}|${p}`)
    }
  }
  const experts = input.subjectTeachers.get(cls.subjectId) || new Set<string>()

  const out: CoverSuggestion[] = []
  for (const t of input.teachers) {
    if (t.id === cls.facultyId) continue
    if (periods.some((p) => busy.has(`${t.id}|${p}`) || input.taken.has(`${t.id}|${p}`))) continue
    const available = input.availability.get(t.id)
    if (available && !periods.every((p) => available.has(`${cls.day}-${p}`))) continue
    const extra = Array.from({ length: 12 }, (_, i) => i + 1).filter((p) => input.taken.has(`${t.id}|${p}`)).length
    const periodsThatDay = (load.get(t.id) || 0) + extra
    if (periodsThatDay + periods.length > Math.min(MAX_PERIODS_PER_DAY_WITH_COVER, input.maxPerDay?.get(t.id) ?? 99)) continue
    const s = {
      facultyId: t.id,
      name: t.name,
      code: t.code,
      teachesSubject: experts.has(t.id),
      knowsClass: knows.has(t.id),
      sameDepartment: t.departmentId === input.departmentId,
      periodsThatDay,
      coversThisWeek: input.coversThisWeek.get(t.id) || 0,
    }
    const reasons = [
      s.teachesSubject ? "Teaches this subject" : s.knowsClass ? "Already teaches this class" : s.sameDepartment ? "Same department" : "Other department",
      `${periodsThatDay} period${periodsThatDay === 1 ? "" : "s"} that day`,
      `${s.coversThisWeek} cover${s.coversThisWeek === 1 ? "" : "s"} this week`,
    ]
    out.push({ ...s, reasons })
  }
  // Subject first, then the class, then the department; between equals the lighter load wins
  const rank = (s: CoverSuggestion) => (s.teachesSubject ? 0 : s.knowsClass ? 1 : s.sameDepartment ? 2 : 3)
  return out.sort(
    (a, b) =>
      rank(a) - rank(b) ||
      a.coversThisWeek - b.coversThisWeek ||
      (a.periodsThatDay === 0 ? 1 : 0) - (b.periodsThatDay === 0 ? 1 : 0) || // avoid calling someone in on a free day
      a.periodsThatDay - b.periodsThatDay ||
      a.name.localeCompare(b.name),
  )
}

/** Monday of the week containing an ISO date */
export function weekStart(date: string): string {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7))
  return d.toISOString().slice(0, 10)
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

/** 0 = Monday … 5 = Saturday, 6 = Sunday */
export function dayIndex(date: string): number {
  return (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7
}

export const isIsoDate = (x: unknown): x is string => typeof x === "string" && /^\d{4}-\d{2}-\d{2}$/.test(x) && !Number.isNaN(Date.parse(`${x}T00:00:00Z`))

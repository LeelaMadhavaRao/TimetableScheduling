// How evenly the inconvenience of a timetable is shared between faculty members.
//
// Each member's weekly burden adds three things the timetable (not the teaching load)
// decides: idle periods between classes, classes in the last two periods of the day (P7-P8 in an 8-period day), and days on campus
// beyond the fewest their load needs. Jain's index over the burdens summarises the spread:
// 1 = everyone carries the same, 1/n = one person carries everything.

export interface FairnessSlot {
  facultyId: string
  day: number
  startPeriod: number
  endPeriod: number
}

export interface FacultyBurden {
  facultyId: string
  periods: number
  idlePeriods: number
  latePeriods: number
  extraDays: number
  burden: number
}

export interface FairnessReport {
  jainIndex: number
  meanBurden: number
  maxBurden: number
  /** Heaviest burden first */
  faculty: FacultyBurden[]
}

/** Most periods a day assumed when working out the fewest days a load needs */
const PERIODS_PER_FULL_DAY = 6

export function fairnessReport(slots: FairnessSlot[], periodsPerDay = 8): FairnessReport {
  const weeks = new Map<string, Map<number, Set<number>>>()
  for (const s of slots) {
    if (!weeks.has(s.facultyId)) weeks.set(s.facultyId, new Map())
    const week = weeks.get(s.facultyId)!
    if (!week.has(s.day)) week.set(s.day, new Set())
    for (let p = s.startPeriod; p <= s.endPeriod; p++) week.get(s.day)!.add(p)
  }

  const faculty = [...weeks].map(([facultyId, week]) => {
    let periods = 0
    let idlePeriods = 0
    let latePeriods = 0
    for (const day of week.values()) {
      const ps = [...day]
      periods += ps.length
      idlePeriods += Math.max(...ps) - Math.min(...ps) + 1 - ps.length
      latePeriods += ps.filter((p) => p > periodsPerDay - 2).length
    }
    const extraDays = Math.max(0, week.size - Math.ceil(periods / PERIODS_PER_FULL_DAY))
    return { facultyId, periods, idlePeriods, latePeriods, extraDays, burden: idlePeriods + latePeriods + extraDays }
  })
  faculty.sort((a, b) => b.burden - a.burden || a.facultyId.localeCompare(b.facultyId))

  const total = faculty.reduce((a, f) => a + f.burden, 0)
  const squares = faculty.reduce((a, f) => a + f.burden ** 2, 0)
  return {
    jainIndex: squares > 0 ? total ** 2 / (faculty.length * squares) : 1,
    meanBurden: faculty.length > 0 ? total / faculty.length : 0,
    maxBurden: faculty[0]?.burden ?? 0,
    faculty,
  }
}

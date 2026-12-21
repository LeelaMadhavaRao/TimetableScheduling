// The college week as rows and columns for grids, exports and forms

import { clock12, dayCount, WEEK_DAYS, type Week } from "../supabase/functions/_shared/week.ts"

export interface PeriodColumn {
  period: number
  start: string
  end: string
  /** Name of the break just before this period */
  breakBefore: string | null
}

export const weekDays = (w: Week): string[] => WEEK_DAYS.slice(0, dayCount(w))
export const weekPeriods = (w: Week): PeriodColumn[] =>
  w.periods.map((p, i) => ({ period: i + 1, start: clock12(p.start), end: clock12(p.end), breakBefore: w.breaks.find((b) => b.after === i)?.name ?? null }))
/** "9:00", or an empty text if the college has since removed the period */
export const startOf = (w: Week, period: number): string => (w.periods[period - 1] ? clock12(w.periods[period - 1].start) : "")
export const endOf = (w: Week, period: number): string => (w.periods[period - 1] ? clock12(w.periods[period - 1].end) : "")
export const periodText = (a: number, b: number): string => (a === b ? `P${a}` : `P${a}–${b}`)

const clock = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`
/** Timings from a start time, a period length and the length of each break; null if the day runs past midnight */
export function buildTimings(start: string, count: number, minutes: number, breaks: { after: number; minutes: number }[]): { start: string; end: string }[] | null {
  let at = Number(start.slice(0, 2)) * 60 + Number(start.slice(3))
  const out = Array.from({ length: count }, (_, i) => {
    const period = { start: clock(at), end: clock(at + minutes) }
    at += minutes + (breaks.find((b) => b.after === i + 1)?.minutes ?? 0)
    return period
  })
  return out[count - 1].end >= "24:00" ? null : out
}

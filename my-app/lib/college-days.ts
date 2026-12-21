// Holidays, exam days and events of a college. On holidays and exam days there are no classes,
// so nobody needs cover and calendars leave those dates out.

import { addDays } from "./cover.ts"

export type DayKind = "holiday" | "exams" | "event"
export interface CollegeDay {
  id: string
  kind: DayKind
  name: string
  from_date: string
  to_date: string
}

export const DAY_KINDS: Record<DayKind, { label: string; hint: string }> = {
  holiday: { label: "Holiday", hint: "No classes" },
  exams: { label: "Exams", hint: "No classes" },
  event: { label: "Event", hint: "Classes as usual" },
}

/** The holiday or exam period that stops classes on this date */
export const closedOn = (days: CollegeDay[], date: string): CollegeDay | undefined =>
  days.find((d) => d.kind === "holiday" && d.from_date <= date && date <= d.to_date) ?? days.find((d) => d.kind === "exams" && d.from_date <= date && date <= d.to_date)

/** Every date without classes, for calendar files */
export function closedDates(days: CollegeDay[]): string[] {
  const out = new Set<string>()
  for (const d of days) {
    if (d.kind === "event") continue
    for (let x = d.from_date, n = 0; x <= d.to_date && n < 400; x = addDays(x, 1), n++) out.add(x)
  }
  return [...out].sort()
}

/** What is wrong with a day from a form, or the cleaned day */
export function readDay(value: unknown): { day: Omit<CollegeDay, "id"> } | { message: string } {
  const v = (value ?? {}) as Record<string, unknown>
  const iso = (x: unknown): x is string => typeof x === "string" && /^\d{4}-\d{2}-\d{2}$/.test(x) && !Number.isNaN(Date.parse(`${x}T00:00:00Z`)) && addDays(x, 0) === x
  const name = String(v.name ?? "").trim().slice(0, 100)
  if (!name) return { message: "Give the day a name" }
  if (!iso(v.from_date)) return { message: `"${name}" needs a date` }
  const to = v.to_date || v.from_date
  if (!iso(to) || to < v.from_date) return { message: `"${name}" ends before it starts` }
  if (to > addDays(v.from_date, 180)) return { message: `"${name}" is longer than 180 days. Check the dates.` }
  if (!["holiday", "exams", "event"].includes(String(v.kind))) return { message: "Choose holiday, exams or event" }
  return { day: { kind: v.kind as DayKind, name, from_date: v.from_date, to_date: to } }
}

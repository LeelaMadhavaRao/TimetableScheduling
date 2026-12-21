// iCalendar (RFC 5545) output, accepted by Google Calendar, Outlook and Apple Calendar.

import { addDays, dayIndex, weekStart } from "./cover.ts"
import { DEFAULT_WEEK, type Week } from "../supabase/functions/_shared/week.ts"

export interface CalendarClass {
  id: string
  title: string
  /** Room */
  location: string
  description: string
  day: number
  startPeriod: number
  endPeriod: number
}

/** India has no daylight saving time, so one fixed offset is enough */
const TZ = "Asia/Kolkata"

const clock = (time: string) => `${time.replace(":", "")}00`
const escape = (s: string) => s.replace(/\\/g, "\\\\").replace(/([;,])/g, "\\$1").replace(/\r?\n/g, "\\n")

/** Lines longer than 75 bytes continue on the next line after a space */
function fold(line: string): string {
  const out: string[] = []
  let current = ""
  let size = 0
  for (const ch of line) {
    const bytes = new TextEncoder().encode(ch).length
    if (size + bytes > 74) {
      out.push(current)
      current = " "
      size = 1
    }
    current += ch
    size += bytes
  }
  return [...out, current].join("\r\n")
}

export interface CalendarOptions {
  weeks?: number
  week?: Week
  /** Dates without classes: holidays and exam days */
  closed?: string[]
}

/** Weekly events from the week of `from` for `weeks` weeks, leaving out the closed dates */
export function buildCalendar(name: string, classes: CalendarClass[], from: string, { weeks = 26, week = DEFAULT_WEEK, closed = [] }: CalendarOptions = {}): string {
  const monday = weekStart(from)
  const stamp = `${from.replace(/-/g, "")}T000000Z`
  const lines = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Timetable Scheduling System//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH",
    `X-WR-CALNAME:${escape(name)}`, `X-WR-TIMEZONE:${TZ}`,
    "BEGIN:VTIMEZONE", `TZID:${TZ}`, "BEGIN:STANDARD", "DTSTART:19700101T000000", "TZOFFSETFROM:+0530", "TZOFFSETTO:+0530", "TZNAME:IST",
    "END:STANDARD", "END:VTIMEZONE",
  ]
  for (const c of classes) {
    const first = week.periods[c.startPeriod - 1]
    const last = week.periods[c.endPeriod - 1]
    if (!first || !last) continue // the college has shortened its day since
    const date = addDays(monday, c.day).replace(/-/g, "")
    const off = closed.filter((d) => dayIndex(d) === c.day && d >= monday && d < addDays(monday, weeks * 7))
    lines.push(
      "BEGIN:VEVENT", `UID:${c.id}@timetable`, `DTSTAMP:${stamp}`,
      `DTSTART;TZID=${TZ}:${date}T${clock(first.start)}`,
      `DTEND;TZID=${TZ}:${date}T${clock(last.end)}`,
      `RRULE:FREQ=WEEKLY;COUNT=${weeks}`,
      ...(off.length > 0 ? [`EXDATE;TZID=${TZ}:${off.map((d) => `${d.replace(/-/g, "")}T${clock(first.start)}`).join(",")}`] : []),
      `SUMMARY:${escape(c.title)}`, `LOCATION:${escape(c.location)}`, `DESCRIPTION:${escape(c.description)}`,
      "END:VEVENT",
    )
  }
  return [...lines, "END:VCALENDAR"].map(fold).join("\r\n") + "\r\n"
}

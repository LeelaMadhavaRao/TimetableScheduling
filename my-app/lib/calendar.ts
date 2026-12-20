// iCalendar (RFC 5545) output, accepted by Google Calendar, Outlook and Apple Calendar.

import { addDays, weekStart } from "./cover.ts"
import { PERIOD_TIMINGS } from "./timetable.ts"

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

/** The timings are written on a 12-hour clock; periods 5-8 are in the afternoon */
const clock = (time: string, period: number) => {
  const [h, m] = time.split(":").map(Number)
  return `${String(period >= 5 && h < 12 ? h + 12 : h).padStart(2, "0")}${String(m).padStart(2, "0")}00`
}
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

/** Weekly events from the week of `from` for `weeks` weeks */
export function buildCalendar(name: string, classes: CalendarClass[], from: string, weeks = 26): string {
  const monday = weekStart(from)
  const stamp = `${from.replace(/-/g, "")}T000000Z`
  const lines = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Timetable Scheduling System//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH",
    `X-WR-CALNAME:${escape(name)}`, `X-WR-TIMEZONE:${TZ}`,
    "BEGIN:VTIMEZONE", `TZID:${TZ}`, "BEGIN:STANDARD", "DTSTART:19700101T000000", "TZOFFSETFROM:+0530", "TZOFFSETTO:+0530", "TZNAME:IST",
    "END:STANDARD", "END:VTIMEZONE",
  ]
  for (const c of classes) {
    const date = addDays(monday, c.day).replace(/-/g, "")
    lines.push(
      "BEGIN:VEVENT", `UID:${c.id}@timetable`, `DTSTAMP:${stamp}`,
      `DTSTART;TZID=${TZ}:${date}T${clock(PERIOD_TIMINGS[c.startPeriod - 1].start, c.startPeriod)}`,
      `DTEND;TZID=${TZ}:${date}T${clock(PERIOD_TIMINGS[c.endPeriod - 1].end, c.endPeriod)}`,
      `RRULE:FREQ=WEEKLY;COUNT=${weeks}`,
      `SUMMARY:${escape(c.title)}`, `LOCATION:${escape(c.location)}`, `DESCRIPTION:${escape(c.description)}`,
      "END:VEVENT",
    )
  }
  return [...lines, "END:VCALENDAR"].map(fold).join("\r\n") + "\r\n"
}

import { buildCalendar, type CalendarClass, type CalendarOptions } from "./calendar"
import { weekDays, weekPeriods } from "./week-view"
import type { Week } from "@/supabase/functions/_shared/week"

// Excel, calendar and print versions of a timetable, for one class, teacher or room or for all

export interface PrintableSlot {
  id: string
  section_id: string
  faculty_id: string
  classroom_id: string
  day_of_week: number
  start_period: number
  end_period: number
  /** Set on lab batches and combined classes */
  link_id?: string | null
  batch?: string | null
  sections: { name: string; year_level?: number } | null
  subjects: { name: string; code: string; subject_type: string } | null
  faculty: { name: string; code: string } | null
  classrooms: { name: string } | null
}

export type By = "section" | "faculty" | "classroom"
const ID: Record<By, "section_id" | "faculty_id" | "classroom_id"> = { section: "section_id", faculty: "faculty_id", classroom: "classroom_id" }

/** One timetable. A combined class is stored once per section; for its teacher and room it is one class. */
export function slotsOf(slots: PrintableSlot[], by: By, id: string): PrintableSlot[] {
  const own = slots.filter((s) => s[ID[by]] === id)
  return by === "section" ? own : mergeCombined(own)
}

export function mergeCombined<T extends PrintableSlot>(slots: T[]): T[] {
  const out = new Map<string, T>()
  for (const s of slots) {
    const key = s.link_id ? [s.link_id, s.day_of_week, s.start_period, s.faculty_id, s.classroom_id, s.batch ?? ""].join("|") : s.id
    const old = out.get(key)
    if (!old) out.set(key, s)
    else if (s.sections && old.sections) out.set(key, { ...old, sections: { ...old.sections, name: [old.sections.name, s.sections.name].sort().join(" + ") } })
  }
  return [...out.values()]
}

/** Periods that are in use; parallel batches count once */
export const usedPeriods = (slots: PrintableSlot[]): number =>
  new Set(slots.flatMap((s) => Array.from({ length: s.end_period - s.start_period + 1 }, (_, i) => `${s.day_of_week}-${s.start_period + i}`))).size

/** Everyone or everything that has a timetable here, in name order */
export function owners(slots: PrintableSlot[], by: By): { id: string; name: string }[] {
  const out = new Map<string, string>()
  for (const s of slots) out.set(s[ID[by]], (by === "section" ? s.sections?.name : by === "faculty" ? s.faculty?.name : s.classrooms?.name) ?? "Unknown")
  return [...out].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
}

/** What to write in a cell: the owner of the timetable is left out, since it is in the title */
export function cellLines(s: PrintableSlot, by: By): string[] {
  return [`${s.subjects?.name ?? ""}${s.batch ? ` (${s.batch})` : ""}`, by === "section" ? "" : (s.sections?.name ?? ""), by === "faculty" ? "" : (s.faculty?.name ?? ""), by === "classroom" ? "" : (s.classrooms?.name ?? "")].filter(Boolean)
}

export function toCalendar(slots: PrintableSlot[], by: By, name: string, from: string, options?: CalendarOptions): string {
  const classes: CalendarClass[] = slots.map((s) => ({
    // Stable across publishes of the same time, so subscribed calendars update instead of duplicating
    id: `${s.section_id}-${s.day_of_week}-${s.start_period}${s.link_id ? `-${s.subjects?.code ?? ""}${s.batch ? `-${s.batch.replace(/\W+/g, "")}` : ""}` : ""}`,
    title: `${s.subjects?.name ?? "Class"}${s.batch ? ` (${s.batch})` : ""}${by === "section" ? "" : ` (${s.sections?.name ?? ""})`}`,
    location: s.classrooms?.name ?? "",
    description: [s.subjects?.code, s.sections?.name, s.faculty?.name].filter(Boolean).join(" · "),
    day: s.day_of_week,
    startPeriod: s.start_period,
    endPeriod: s.end_period,
  }))
  return buildCalendar(name, classes, from, options)
}

// --- browser only ----------------------------------------------------------------

export function saveFile(content: Blob, name: string) {
  const url = URL.createObjectURL(content)
  const a = document.createElement("a")
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}
export const safeName = (s: string) => s.replace(/[^\w-]+/g, "-").replace(/^-|-$/g, "") || "timetable"

/** One worksheet per class, teacher or room */
export async function saveExcel(slots: PrintableSlot[], by: By, which: { id: string; name: string }[], fileName: string, week: Week) {
  const { default: write } = await import("write-excel-file/browser")
  const columns = weekPeriods(week)
  const used = new Set<string>()
  const sheetName = (name: string) => {
    // Excel allows 31 characters, no []:*?/\ and no duplicates
    const base = name.replace(/[[\]:*?/\\']/g, " ").trim().slice(0, 28) || "Sheet"
    let out = base
    for (let i = 2; used.has(out.toLowerCase()); i++) out = `${base.slice(0, 25)} ${i}`
    used.add(out.toLowerCase())
    return out
  }
  const head = { fontWeight: "bold" as const, backgroundColor: "#DCE6F5", align: "center" as const, alignVertical: "center" as const, borderStyle: "thin" as const, wrap: true }
  const body = { align: "center" as const, alignVertical: "center" as const, borderStyle: "thin" as const, wrap: true }
  const sheets = which.map((w) => {
    const own = slotsOf(slots, by, w.id)
    const rows = weekDays(week).map((day, d) => {
      const row: (object | null)[] = [{ value: day, type: String, ...head }]
      for (let p = 1; p <= columns.length; ) {
        const here = own.filter((s) => s.day_of_week === d && s.start_period === p)
        const span = Math.max(1, ...here.map((s) => s.end_period - s.start_period + 1))
        row.push({ value: here.map((s) => cellLines(s, by).join("\n")).join("\n\n"), type: String, ...body, ...(span > 1 ? { columnSpan: span } : {}), ...(here[0]?.subjects?.subject_type === "lab" ? { backgroundColor: "#E4F1E8" } : {}) })
        for (let i = 1; i < span; i++) row.push(null) // covered by the cell that spans them
        p += span
      }
      return row
    })
    return {
      sheet: sheetName(w.name),
      data: [[{ value: w.name, type: String, fontWeight: "bold", fontSize: 14 }], [{ value: "Day", type: String, ...head }, ...columns.map((t) => ({ value: `P${t.period}\n${t.start}–${t.end}`, type: String, ...head }))], ...rows],
      columns: [{ width: 12 }, ...columns.map(() => ({ width: 20 }))],
      orientation: "landscape" as const,
    }
  })
  // The library's cell types cannot express rows built cell by cell
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  saveFile(await write(sheets as any).toBlob(), `${fileName}.xlsx`)
}

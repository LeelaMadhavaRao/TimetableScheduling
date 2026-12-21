import jsPDF from "jspdf"
import autoTable, { type RowInput } from "jspdf-autotable"
import type { PrintableSlot } from "@/lib/timetable-export"
import { weekDays, weekPeriods } from "@/lib/week-view"
import { DEFAULT_WEEK, type Week } from "@/supabase/functions/_shared/week"

type Rgb = [number, number, number]
const NAVY: Rgb = [30, 58, 138]

/** One A4 page per class: periods down, days across */
export async function generateTimetablePDF(slots: PrintableSlot[], jobId: string, isOptimized: boolean, week: Week = DEFAULT_WEEK) {
  const doc = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" })
  doc.setProperties({
    title: `Timetable - ${isOptimized ? "Optimized" : "Base"}`, subject: "Academic Timetable", author: "Timetable Scheduling System",
    keywords: "timetable, schedule", creator: "Timetable Scheduling System",
  })
  const days = weekDays(week)
  const columns = weekPeriods(week)
  const bySection = new Map<string, PrintableSlot[]>()
  for (const s of slots) if (s.sections?.name) bySection.set(s.sections.name, [...(bySection.get(s.sections.name) || []), s])

  const names = [...bySection.keys()].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
  names.forEach((name, page) => {
    if (page > 0) doc.addPage()
    const own = bySection.get(name)!

    doc.setFillColor(...NAVY)
    doc.rect(0, 0, 297, 34, "F")
    doc.setFillColor(59, 130, 246)
    doc.rect(0, 32, 297, 2, "F")
    doc.setTextColor(255, 255, 255)
    doc.setFontSize(20)
    doc.setFont("helvetica", "bold")
    doc.text(name, 148.5, 15, { align: "center" })
    doc.setFontSize(9)
    doc.setFont("helvetica", "normal")
    doc.setTextColor(200, 220, 255)
    doc.text(`Printed ${new Date().toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric" })}`, 15, 28)
    // Only an unfinished timetable needs a mark
    if (!isOptimized) {
      doc.setFillColor(245, 158, 11)
      doc.roundedRect(247, 23, 35, 7, 1.5, 1.5, "F")
      doc.setTextColor(255, 255, 255)
      doc.setFontSize(8)
      doc.setFont("helvetica", "bold")
      doc.text("FIRST STAGE", 264.5, 28, { align: "center" })
    }

    // Each period of a day belongs to the block that started first, so a clash can never shift a
    // row. Lab batches that start together share one cell.
    const block = new Map<string, { start: number; end: number; slots: PrintableSlot[] }>()
    for (const s of [...own].sort((a, b) => a.start_period - b.start_period)) {
      const at = (p: number) => `${s.day_of_week}-${p}`
      const there = block.get(at(s.start_period))
      if (there) {
        there.slots.push(s)
        continue
      }
      const b = { start: s.start_period, end: s.start_period, slots: [s] }
      for (let p = s.start_period; p <= s.end_period && !block.has(at(p)); p++) {
        block.set(at(p), b)
        b.end = p
      }
    }

    const body: RowInput[] = []
    for (const c of columns) {
      if (c.breakBefore) body.push([{ content: c.breakBefore, colSpan: days.length + 1, styles: { fillColor: [241, 245, 249], textColor: [100, 116, 139], fontSize: 7, cellPadding: 0.8 } }])
      const row: RowInput = [{ content: `P${c.period}\n${c.start}-${c.end}`, styles: { fontStyle: "bold", fillColor: [240, 245, 255], textColor: NAVY } }]
      days.forEach((_, d) => {
        const b = block.get(`${d}-${c.period}`)
        if (!b) return (row as unknown[]).push("")
        if (b.start !== c.period) {
          // The row above already covers this cell, unless a break row came between them
          if (!c.breakBefore) return
          return (row as unknown[]).push({ content: "(continued)", rowSpan: spanFrom(columns, c.period, b.end), styles: { fillColor: [248, 250, 252], fontSize: 7 } })
        }
        const lab = b.slots.some((s) => s.subjects?.subject_type === "lab")
        const many = b.slots.length > 1
        const content = b.slots
          .map((s) => {
            const teacher = s.faculty ? `${s.faculty.name}${s.faculty.code ? ` (${s.faculty.code})` : ""}` : ""
            const title = `${s.subjects?.code ?? ""}${s.batch ? ` ${s.batch}` : ""}`
            return many ? [title, s.faculty?.code || teacher, s.classrooms?.name].filter(Boolean).join(" · ") : [title, s.subjects?.name?.slice(0, 32), teacher, s.classrooms?.name].filter(Boolean).join("\n")
          })
          .join("\n")
        ;(row as unknown[]).push({ content, rowSpan: spanFrom(columns, c.period, b.end), styles: { fillColor: lab ? [254, 243, 199] : [219, 234, 254], textColor: [0, 0, 0], fontSize: many ? 6.5 : 7.5 } })
      })
      body.push(row)
    }

    autoTable(doc, {
      startY: 40,
      head: [["Period", ...days]],
      body,
      theme: "grid",
      styles: { fontSize: 7, cellPadding: columns.length > 8 ? 1 : 1.6, lineColor: [200, 210, 225], lineWidth: 0.25, textColor: [20, 20, 20], halign: "center", valign: "middle" },
      headStyles: { fillColor: NAVY, textColor: [255, 255, 255], fontStyle: "bold", fontSize: 9 },
      columnStyles: { 0: { cellWidth: 22 } },
      margin: { left: 8, right: 8, bottom: 14 },
      pageBreak: "avoid",
    })

    doc.setFontSize(8)
    doc.setTextColor(110, 110, 110)
    doc.setFont("helvetica", "normal")
    doc.text("Blue: theory   Yellow: lab", 10, 205)
    doc.text("Timetable Scheduling System", 148.5, 205, { align: "center" })
    doc.text(`Page ${page + 1} of ${names.length}`, 287, 205, { align: "right" })
  })

  const fileName = `${jobId === "timetable" ? "timetable" : `timetable-${jobId.slice(0, 8)}`}.pdf`
  doc.save(fileName)
  return fileName
}

/** Rows a block covers from a period on, up to the next break row */
function spanFrom(columns: { period: number; breakBefore: string | null }[], from: number, to: number): number {
  let n = 1
  while (from + n <= to && !columns[from + n - 1].breakBefore) n++
  return n
}

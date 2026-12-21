"use client"

import { Fragment, useMemo, useState, useSyncExternalStore } from "react"
import { CalendarPlus, ChevronLeft, ChevronRight, FileSpreadsheet, FileText, Link2, Printer } from "lucide-react"
import { Button } from "@/components/ui/button"
import { cellLines, owners, safeName, saveExcel, saveFile, slotsOf, toCalendar, usedPeriods, type By, type PrintableSlot } from "@/lib/timetable-export"
import { useWeek } from "@/components/use-week"
import { closedDates, type CollegeDay } from "@/lib/college-days"
import { weekDays, weekPeriods } from "@/lib/week-view"
import type { Week } from "@/supabase/functions/_shared/week"

const VIEWS: { id: By; label: string }[] = [
  { id: "section", label: "Class" },
  { id: "faculty", label: "Teacher" },
  { id: "classroom", label: "Room" },
]

// The address is only known in the browser; the server renders without the calendar links
const noChanges = () => () => {}
const useHost = () => useSyncExternalStore(noChanges, () => window.location.host, () => null)

interface Props {
  slots: PrintableSlot[]
  /** Set on the public page: enables calendar subscriptions and links to one timetable */
  shareToken?: string
  initial?: { by: By; id: string }
  /** Given on the public page, where the visitor is not signed in */
  week?: Week
  days?: CollegeDay[]
  /** Public page: show and subscribe to one student's own classes */
}

/** Read-only timetable with search, print and export. Used in the portals and on shared links. */
export function TimetableViewer({ slots, shareToken, initial, week: givenWeek, days = [] }: Props) {
  const week = useWeek(givenWeek)
  const columns = weekPeriods(week)
  const [by, setBy] = useState<By>(initial?.by ?? "section")
  const [chosen, setChosen] = useState<Partial<Record<By, string>>>(initial ? { [initial.by]: initial.id } : {})
  const [note, setNote] = useState<string | null>(null)
  const host = useHost()
  const list = useMemo(() => owners(slots, by), [slots, by])
  const current = list.find((o) => o.id === chosen[by]) ?? list[0]
  const own = useMemo(() => (current ? slotsOf(slots, by, current.id) : []), [slots, by, current])
  const periods = usedPeriods(own)
  const step = (d: number) => setChosen({ ...chosen, [by]: list[(list.indexOf(current) + d + list.length) % list.length].id })

  const run = async (what: () => Promise<void> | void, done?: string) => {
    setNote(null)
    try {
      await what()
      if (done) setNote(done)
    } catch (e) {
      console.error("Export error:", e)
      setNote("That did not work. Please try again.")
    }
  }
  const pdf = () =>
    run(async () => {
      const { generateTimetablePDF } = await import("@/lib/pdf-generator")
      await generateTimetablePDF(slots, "timetable", true, week)
    })
  const ics = () => run(() => saveFile(new Blob([toCalendar(own, by, `${current.name} timetable`, new Date().toLocaleDateString("en-CA"), { week, closed: closedDates(days) })], { type: "text/calendar" }), `${safeName(current.name)}.ics`))

  if (!current) return <p className="rounded-lg border border-dashed border-slate-600 p-8 text-center text-slate-300">No classes are published yet.</p>

  const query = `by=${by}&id=${current.id}`
  const feed = shareToken && host ? `${host}/api/calendar/${shareToken}?${query}` : null

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2 print:hidden">
        <div role="group" aria-label="Show timetable by" className="flex rounded-lg border border-slate-600 bg-slate-800 p-0.5">
          {VIEWS.map((v) => (
            <button key={v.id} type="button" aria-pressed={by === v.id} onClick={() => setBy(v.id)} className={`rounded-md px-3 py-1.5 text-sm ${by === v.id ? "bg-blue-600 text-white" : "text-slate-300 hover:text-white"}`}>{v.label}</button>
          ))}
        </div>
        <div className="flex items-center">
          <Button variant="ghost" size="icon-sm" aria-label="Previous" onClick={() => step(-1)}><ChevronLeft /></Button>
          <select aria-label="Choose timetable" value={current.id} onChange={(e) => setChosen({ ...chosen, [by]: e.target.value })} className="h-9 max-w-56 rounded-md border border-slate-600 bg-slate-800 px-2 text-sm text-white">
            {list.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </select>
          <Button variant="ghost" size="icon-sm" aria-label="Next" onClick={() => step(1)}><ChevronRight /></Button>
        </div>
        <div className="flex flex-wrap gap-2 sm:ml-auto">
          <Button variant="outline" size="sm" onClick={() => window.print()}><Printer />Print</Button>
          <Button variant="outline" size="sm" onClick={() => run(() => saveExcel(slots, by, [current], safeName(current.name), week))}><FileSpreadsheet />Excel</Button>
          {!shareToken && <Button variant="outline" size="sm" onClick={() => run(() => saveExcel(slots, by, list, `all-${by === "section" ? "classes" : by === "faculty" ? "teachers" : "rooms"}`, week))}><FileSpreadsheet />Excel, all {by === "section" ? "classes" : by === "faculty" ? "teachers" : "rooms"}</Button>}
          {!shareToken && <Button variant="outline" size="sm" onClick={pdf}><FileText />PDF, all classes</Button>}
          {feed && (
            <>
              <Button asChild variant="outline" size="sm"><a href={`https://calendar.google.com/calendar/r?cid=${encodeURIComponent(`webcal://${feed}`)}`} target="_blank" rel="noreferrer"><CalendarPlus />Google Calendar</a></Button>
              <Button asChild variant="outline" size="sm"><a href={`webcal://${feed}`}><CalendarPlus />Other calendar</a></Button>
              <Button variant="outline" size="sm" onClick={() => run(() => navigator.clipboard.writeText(`${window.location.origin}/share/${shareToken}?${query}`), "Link copied")}><Link2 />Copy link</Button>
            </>
          )}
          {!shareToken && <Button variant="outline" size="sm" onClick={ics}><CalendarPlus />Calendar file</Button>}
        </div>
      </div>
      {note && <p role="status" className="text-sm text-slate-200 print:hidden">{note}</p>}

      <div className="rounded-lg border border-slate-700 bg-slate-900/60 p-4 print:border-0 print:bg-white print:p-0">
        <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-lg font-semibold text-white print:text-black">{current.name}</h2>
          <p className="text-sm text-slate-400 print:text-black">{periods} periods a week</p>
        </div>
        <div className="overflow-x-auto print:overflow-visible">
          <table className="w-full min-w-[52rem] table-fixed border-collapse text-sm print:min-w-0 print:text-[8pt]">
            <thead>
              <tr>
                <th scope="col" className="w-16 border border-slate-700 p-2 text-left font-medium text-slate-300 print:border-black print:text-black">Day</th>
                {columns.map((t) => (
                  <Fragment key={t.period}>
                    {t.breakBefore && <th aria-label={t.breakBefore} title={t.breakBefore} className="w-3 border border-slate-700 bg-slate-800 print:border-black" />}
                    <th scope="col" className="border border-slate-700 p-2 text-center print:border-black">
                      <div className="font-semibold text-white print:text-black">P{t.period}</div>
                      <div className="text-xs font-normal text-slate-400 print:text-black">{t.start}–{t.end}</div>
                    </th>
                  </Fragment>
                ))}
              </tr>
            </thead>
            <tbody>
              {weekDays(week).map((day, d) => {
                const cells: React.ReactNode[] = []
                for (let p = 1; p <= columns.length; ) {
                  if (columns[p - 1].breakBefore) cells.push(<td key={`break-${p}`} className="border border-slate-700 bg-slate-800 print:border-black" />)
                  const here = own.filter((s) => s.day_of_week === d && s.start_period === p)
                  const span = Math.max(1, ...here.map((s) => s.end_period - s.start_period + 1))
                  // A class may run through a short tea break; its cell then covers that column too
                  const breaks = columns.slice(p, p + span - 1).filter((c) => c.breakBefore).length
                  const lab = here.some((s) => s.subjects?.subject_type === "lab")
                  cells.push(
                    <td key={p} colSpan={span + breaks} className={`h-16 border border-slate-700 p-2 align-top print:h-12 print:border-black print:p-1 print:bg-white ${here.length === 0 ? "" : lab ? "bg-violet-500/15" : "bg-sky-500/10"}`}>
                      {here.map((s) => {
                        const [title, ...rest] = cellLines(s, by)
                        return (
                          <div key={s.id} className={here.length > 1 ? "mb-1.5 last:mb-0" : ""}>
                            <p className="font-semibold leading-tight text-white break-words print:text-black">{title}{lab && !/\blab\b/i.test(title) && <span className="ml-1 text-xs font-normal text-violet-200 print:text-black">Lab</span>}</p>
                            {rest.map((line) => <p key={line} className="text-xs text-slate-300 print:text-[7pt] print:leading-tight print:text-black">{line}</p>)}
                          </div>
                        )
                      })}
                    </td>,
                  )
                  p += span
                }
                return <tr key={day} className="break-inside-avoid"><th scope="row" className="border border-slate-700 p-2 text-left font-medium text-white print:border-black print:text-black">{day.slice(0, 3)}</th>{cells}</tr>
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}

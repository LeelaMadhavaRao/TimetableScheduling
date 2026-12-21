"use client"

import { useEffect, useMemo, useState } from "react"
import { Loader2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { useWeek } from "@/components/use-week"
import { getSupabaseBrowserClient } from "@/lib/client"
import type { Faculty } from "@/lib/database"
import { weekDays, weekPeriods } from "@/lib/week-view"

interface Props {
  faculty: Faculty
  open: boolean
  onOpenChange: (open: boolean) => void
}

type Mark = "ok" | "avoid" | "off"
const NEXT: Record<Mark, Mark> = { ok: "avoid", avoid: "off", off: "ok" }
const LOOK: Record<Mark, { label: string; text: string; style: string }> = {
  ok: { label: "Available", text: "", style: "bg-emerald-500/15 hover:bg-emerald-500/30" },
  avoid: { label: "Rather not", text: "Rather not", style: "bg-amber-500/25 text-amber-100 hover:bg-amber-500/40" },
  off: { label: "Not available", text: "Away", style: "bg-slate-950/70 text-slate-400 hover:bg-slate-900" },
}

/** When a teacher can teach, when they would rather not, and their daily limit: one grid, one save */
export function AvailabilityDialog({ faculty, open, onOpenChange }: Props) {
  const week = useWeek()
  const days = useMemo(() => weekDays(week), [week])
  const columns = useMemo(() => weekPeriods(week), [week])
  const [marks, setMarks] = useState<Record<string, Mark>>({})
  const [limit, setLimit] = useState(0)
  const [oldRows, setOldRows] = useState<string[]>([])
  const [booked, setBooked] = useState<Map<string, string>>(new Map())
  const [busy, setBusy] = useState<"load" | "save" | null>("load")
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    let live = true
    const db = getSupabaseBrowserClient()
    const load = async () => {
      setBusy("load")
      setError(null)
      const [rows, wishes, taught] = await Promise.all([
        db.from("faculty_availability").select("id, day_of_week, start_period, end_period").eq("faculty_id", faculty.id),
        db.from("faculty").select("max_per_day, avoid_slots").eq("id", faculty.id).maybeSingle(),
        db.from("committed_timetable").select("day_of_week, start_period, end_period, section_id, subject_id").eq("faculty_id", faculty.id),
      ])
      const ids = (key: "section_id" | "subject_id") => [...new Set((taught.data || []).map((r: Record<string, string>) => r[key]))]
      const [sections, subjects] = await Promise.all([
        db.from("sections").select("id, name").in("id", ids("section_id")),
        db.from("subjects").select("id, code").in("id", ids("subject_id")),
      ])
      if (!live) return
      const name = new Map<string, string>([
        ...(sections.data || []).map((s: { id: string; name: string }): [string, string] => [s.id, s.name]),
        ...(subjects.data || []).map((s: { id: string; code: string }): [string, string] => [s.id, s.code]),
      ])
      const declared = new Set<string>()
      for (const r of rows.data || []) for (let p = r.start_period; p <= r.end_period; p++) declared.add(`${r.day_of_week}-${p}`)
      const next: Record<string, Mark> = {}
      days.forEach((_, d) =>
        columns.forEach(({ period }) => {
          const key = `${d}-${period}`
          if (declared.size > 0 && !declared.has(key)) next[key] = "off"
          else if ((wishes.data?.avoid_slots || []).includes(key)) next[key] = "avoid"
        }),
      )
      const used = new Map<string, string>()
      for (const r of taught.data || []) {
        const label = [name.get(r.subject_id), name.get(r.section_id)].filter(Boolean).join(" ")
        for (let p = r.start_period; p <= r.end_period; p++) used.set(`${r.day_of_week}-${p}`, label || "Teaching")
      }
      setMarks(next)
      setLimit(wishes.data?.max_per_day || 0)
      setOldRows((rows.data || []).map((r: { id: string }) => r.id))
      setBooked(used)
      if (rows.error) setError(rows.error.message)
      setBusy(null)
    }
    load()
    return () => {
      live = false
    }
  }, [open, faculty.id, days, columns])

  const markOf = (key: string): Mark => marks[key] ?? "ok"
  const paint = (keys: string[]) => {
    const mark = NEXT[markOf(keys[0])]
    setMarks((m) => ({ ...m, ...Object.fromEntries(keys.map((k) => [k, mark])) }))
  }

  const save = async () => {
    const cells = days.flatMap((_, d) => columns.map((c) => ({ d, p: c.period, mark: markOf(`${d}-${c.period}`) })))
    const off = cells.some((c) => c.mark === "off")
    if (off && cells.every((c) => c.mark === "off")) return setError("Leave at least one period available. To stop scheduling this teacher, remove their subjects.")
    setBusy("save")
    setError(null)
    const ranges: { faculty_id: string; day_of_week: number; start_period: number; end_period: number }[] = []
    if (off) {
      for (const c of cells) {
        if (c.mark === "off") continue
        const last = ranges[ranges.length - 1]
        if (last && last.day_of_week === c.d && last.end_period === c.p - 1) last.end_period = c.p
        else ranges.push({ faculty_id: faculty.id, day_of_week: c.d, start_period: c.p, end_period: c.p })
      }
    }
    const db = getSupabaseBrowserClient()
    // New rows first: if something fails half way, no available time is lost
    const added = ranges.length > 0 ? await db.from("faculty_availability").insert(ranges) : { error: null }
    const removed = added.error || oldRows.length === 0 ? added : await db.from("faculty_availability").delete().in("id", oldRows)
    const wishes = removed.error
      ? removed
      : await db.from("faculty").update({ max_per_day: limit || null, avoid_slots: cells.filter((c) => c.mark === "avoid").map((c) => `${c.d}-${c.p}`) }).eq("id", faculty.id)
    setBusy(null)
    if (wishes.error) return setError(`Not everything was saved: ${wishes.error.message}`)
    onOpenChange(false)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>When can {faculty.name} teach?</DialogTitle>
          <DialogDescription>Click a period to change it: available, rather not, not available. Click a day or a period number to change the whole row or column.</DialogDescription>
        </DialogHeader>
        {busy === "load" ? (
          <p className="flex items-center gap-2 py-10 text-slate-300"><Loader2 className="size-4 animate-spin" />Loading…</p>
        ) : (
          <div className="space-y-4">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[36rem] table-fixed border-separate border-spacing-1 text-xs">
                <thead>
                  <tr>
                    <th className="w-14" />
                    {columns.map((c) => (
                      <th key={c.period} scope="col">
                        <button type="button" onClick={() => paint(days.map((_, d) => `${d}-${c.period}`))} className="w-full rounded py-1 text-slate-200 hover:bg-slate-700">P{c.period}<span className="block font-normal text-slate-400">{c.start}</span></button>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {days.map((day, d) => (
                    <tr key={day}>
                      <th scope="row"><button type="button" onClick={() => paint(columns.map((c) => `${d}-${c.period}`))} className="w-full rounded py-2 text-left text-slate-200 hover:bg-slate-700">{day.slice(0, 3)}</button></th>
                      {columns.map((c) => {
                        const key = `${d}-${c.period}`
                        const look = LOOK[markOf(key)]
                        const taught = booked.get(key)
                        return (
                          <td key={key}>
                            <button type="button" onClick={() => paint([key])} aria-label={`${day} period ${c.period}: ${look.label}${taught ? `, teaching ${taught}` : ""}`} title={taught ? `Teaching ${taught} in a published timetable` : look.label} className={`h-11 w-full truncate rounded px-1 ${look.style} ${taught ? "ring-1 ring-sky-400" : ""}`}>
                              {taught ? <span className="text-sky-200">{taught}</span> : look.text}
                            </button>
                          </td>
                        )
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-slate-300">
              {(Object.keys(LOOK) as Mark[]).map((m) => <span key={m} className="flex items-center gap-1.5"><span className={`size-3 rounded ${LOOK[m].style}`} />{LOOK[m].label}</span>)}
              <span className="flex items-center gap-1.5"><span className="size-3 rounded ring-1 ring-sky-400" />Teaching now</span>
            </div>
            <label className="flex flex-wrap items-center gap-2 text-sm text-slate-200">
              Most periods a day
              <select value={limit} onChange={(e) => setLimit(Number(e.target.value))} className="h-9 rounded-md border border-slate-600 bg-slate-900 px-2 text-white">
                <option value={0}>{week.rules.teacherPerDay ? `College rule (${week.rules.teacherPerDay})` : "No limit"}</option>
                {columns.map((c) => <option key={c.period} value={c.period}>{c.period}</option>)}
              </select>
            </label>
            <p className="text-xs text-slate-400">&quot;Not available&quot; is always respected. &quot;Rather not&quot; is avoided when possible. Published timetables do not change until they are generated or edited again.</p>
          </div>
        )}
        {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={save} disabled={!!busy}>{busy === "save" && <Loader2 className="animate-spin" />}Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

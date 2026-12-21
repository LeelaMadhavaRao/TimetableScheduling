"use client"

import { Fragment, useMemo, useState } from "react"
import { Check, Loader2, Plus, RotateCcw, Trash2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { forgetWeek } from "@/components/use-week"
import { buildTimings, weekDays, weekPeriods } from "@/lib/week-view"
import { DEFAULT_WEEK, lastPeriod, MAX_PERIODS, parseWeek, WEEK_DAYS, type Week } from "@/supabase/functions/_shared/week"

const FIELD = "h-9 rounded-md border border-slate-600 bg-slate-900 px-2 text-sm text-white"
const PANEL = "space-y-4 rounded-lg border border-slate-700 bg-slate-800/60 p-5"
const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3))
const numbers = (n: number, from = 1) => Array.from({ length: n }, (_, i) => i + from)

export function WeekForm({ saved }: { saved: Week }) {
  const [week, setWeek] = useState<Week>(saved)
  const [length, setLength] = useState(Math.max(10, minutes(saved.periods[0].end) - minutes(saved.periods[0].start)))
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null)
  const n = week.periods.length
  const change = (patch: Partial<Week>) => {
    setNote(null)
    setWeek((w) => ({ ...w, ...patch }))
  }
  const rule = (patch: Partial<Week["rules"]>) => change({ rules: { ...week.rules, ...patch } })
  const problem = useMemo(() => {
    const r = parseWeek(week)
    return "message" in r ? r.message : null
  }, [week])
  const gapAfter = (after: number) => (week.periods[after] ? Math.max(0, minutes(week.periods[after].start) - minutes(week.periods[after - 1].end)) : 0)

  /** Works out all timings again from the start time, the period length and the breaks */
  const refill = ({ start = week.periods[0].start, count = n, size = length, breaks = week.breaks, gaps = week.breaks.map((b) => gapAfter(b.after)) }: { start?: string; count?: number; size?: number; breaks?: Week["breaks"]; gaps?: number[] }) => {
    const all = breaks.map((b, i) => ({ ...b, minutes: gaps[i] })).filter((b) => b.after < count).sort((a, b) => a.after - b.after)
    const periods = buildTimings(start, count, size, all)
    if (!periods) return setNote({ ok: false, text: "The day would run past midnight" })
    const fit = (list: number[]) => list.map((d) => (d === n ? count : Math.min(d, count)))
    change({
      periods, days: fit(week.days), lateDays: fit(week.lateDays), breaks: all.map(({ after, name, splits }) => ({ after, name, splits })),
      rules: { ...week.rules, labPeriods: Math.min(week.rules.labPeriods, count), subjectPerDay: Math.min(week.rules.subjectPerDay, count) },
    })
  }
  const gaps = week.breaks.map((b) => gapAfter(b.after))
  const free = numbers(n - 1).filter((a) => !week.breaks.some((b) => b.after === a))
  const editBreak = (i: number, patch: Partial<Week["breaks"][number]>) => week.breaks.map((b, j) => (j === i ? { ...b, ...patch } : b))

  const setDay = (d: number, v: number) => {
    const longer = week.lateYears.length > 0 && week.lateDays[d] > week.days[d]
    change({ days: week.days.map((x, j) => (j === d ? v : x)), lateDays: week.lateDays.map((x, j) => (j === d ? (longer ? Math.max(x, v) : v) : x)) })
  }

  const save = async () => {
    setBusy(true)
    setNote(null)
    try {
      const r = await fetch("/api/college/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ week }) })
      const body = await r.json()
      if (!r.ok) return setNote({ ok: false, text: body.message })
      setWeek(body.week)
      forgetWeek()
      const hit = body.affected as string[]
      setNote({
        ok: hit.length === 0,
        text: hit.length === 0 ? "Saved. New timetables use these timings and rules." : `Saved. The published timetables of ${hit.join(", ")} have classes outside these times. Generate or edit them again.`,
      })
    } catch {
      setNote({ ok: false, text: "No connection. Nothing was saved." })
    } finally {
      setBusy(false)
    }
  }

  const days = weekDays(week)
  const columns = weekPeriods(week)
  const late = week.lateYears.length > 0

  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_26rem]">
      <div className="space-y-6">
        <section className={PANEL}>
          <h2 className="font-semibold text-white">1. Periods</h2>
          <div className="flex flex-wrap items-end gap-4 text-sm text-slate-300">
            <label>First period starts<input type="time" value={week.periods[0].start} onChange={(e) => e.target.value && refill({ start: e.target.value })} className={`mt-1 block ${FIELD}`} /></label>
            <label>Periods a day<select value={n} onChange={(e) => refill({ count: Number(e.target.value) })} className={`mt-1 block ${FIELD}`}>{numbers(MAX_PERIODS).map((v) => <option key={v} value={v}>{v}</option>)}</select></label>
            <label>Minutes each<input type="number" min={10} max={180} value={length} onChange={(e) => { const v = Number(e.target.value); setLength(v); if (v >= 10 && v <= 180) refill({ size: v }) }} className={`mt-1 block w-24 ${FIELD}`} /></label>
          </div>
          <div>
            <h3 className="mb-2 text-sm font-medium text-slate-200">Breaks</h3>
            <ul className="space-y-2">
              {week.breaks.map((b, i) => (
                <li key={i} className="flex flex-wrap items-center gap-2 text-sm text-slate-300">
                  <input aria-label="Name of the break" value={b.name} maxLength={30} onChange={(e) => change({ breaks: editBreak(i, { name: e.target.value }) })} className={`w-28 ${FIELD}`} />
                  after
                  <select aria-label={`${b.name} comes after`} value={b.after} onChange={(e) => refill({ breaks: editBreak(i, { after: Number(e.target.value) }), gaps })} className={FIELD}>
                    {[b.after, ...free].sort((x, y) => x - y).map((a) => <option key={a} value={a}>P{a}</option>)}
                  </select>
                  for
                  <input aria-label={`Minutes of ${b.name}`} type="number" min={0} max={240} value={gaps[i]} onChange={(e) => refill({ gaps: gaps.map((g, j) => (j === i ? Math.max(0, Number(e.target.value)) : g)) })} className={`w-20 ${FIELD}`} />
                  minutes
                  <label className="flex items-center gap-1.5"><input type="checkbox" checked={!b.splits} onChange={(e) => change({ breaks: editBreak(i, { splits: !e.target.checked }) })} className="accent-blue-600" />labs may run through it</label>
                  <Button variant="ghost" size="icon-sm" aria-label={`Remove ${b.name}`} onClick={() => refill({ breaks: week.breaks.filter((_, j) => j !== i), gaps: gaps.filter((_, j) => j !== i) })}><Trash2 /></Button>
                </li>
              ))}
            </ul>
            {free.length > 0 && <Button variant="outline" size="sm" className="mt-2" onClick={() => refill({ breaks: [...week.breaks, { after: free[Math.min(1, free.length - 1)], name: "Short break", splits: false }], gaps: [...gaps, 15] })}><Plus />Add a break</Button>}
          </div>
          <details>
            <summary className="cursor-pointer text-sm text-slate-200">Set each period by hand</summary>
            <div className="mt-3 grid gap-2 sm:grid-cols-2">
              {week.periods.map((p, i) => (
                <div key={i} className="flex items-center gap-2 text-sm text-slate-300">
                  <span className="w-8">P{i + 1}</span>
                  {(["start", "end"] as const).map((key) => (
                    <Fragment key={key}>
                      {key === "end" && "to"}
                      <input type="time" aria-label={`Period ${i + 1} ${key}s`} value={p[key]} onChange={(e) => change({ periods: week.periods.map((x, j) => (j === i ? { ...x, [key]: e.target.value } : x)) })} className={FIELD} />
                    </Fragment>
                  ))}
                </div>
              ))}
            </div>
          </details>
        </section>

        <section className={PANEL}>
          <h2 className="font-semibold text-white">2. Days</h2>
          <div className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
            {WEEK_DAYS.map((day, d) => (
              <label key={day} className="flex items-center gap-3 text-sm text-slate-200">
                <span className="w-24">{day}</span>
                <select value={week.days[d]} onChange={(e) => setDay(d, Number(e.target.value))} className={`flex-1 ${FIELD}`}>
                  <option value={0}>No classes</option>
                  {numbers(n).map((v) => <option key={v} value={v}>{v === n ? "Full day" : `Until P${v}`}</option>)}
                </select>
              </label>
            ))}
          </div>
          <div className="text-sm text-slate-300">
            <p>Years with a longer day (for example first-year labs on Saturday afternoon)</p>
            <div className="mt-2 flex flex-wrap gap-4">
              {numbers(4).map((y) => <label key={y} className="flex items-center gap-1.5"><input type="checkbox" checked={week.lateYears.includes(y)} onChange={(e) => change({ lateYears: e.target.checked ? [...week.lateYears, y].sort() : week.lateYears.filter((x) => x !== y) })} className="accent-blue-600" />Year {y}</label>)}
            </div>
            {late && (
              <div className="mt-3 flex flex-wrap gap-x-6 gap-y-2">
                {WEEK_DAYS.map((day, d) => week.days[d] < n && (
                  <label key={day} className="flex items-center gap-2">{day}
                    <select aria-label={`${day} for these years`} value={Math.max(week.lateDays[d], week.days[d])} onChange={(e) => change({ lateDays: week.lateDays.map((x, j) => (j === d ? Number(e.target.value) : x)) })} className={FIELD}>
                      {numbers(n + 1 - week.days[d], week.days[d]).map((v) => <option key={v} value={v}>{v === week.days[d] ? "Same as others" : v === n ? "Full day" : `Until P${v}`}</option>)}
                    </select>
                  </label>
                ))}
              </div>
            )}
          </div>
        </section>

        <section className={PANEL}>
          <h2 className="font-semibold text-white">3. Rules</h2>
          <div className="grid gap-4 text-sm text-slate-200 sm:grid-cols-2">
            <Choice label="One subject, per class and day" value={week.rules.subjectPerDay} onChange={(v) => rule({ subjectPerDay: v })} options={numbers(n).map((v) => [v, `At most ${v} period${v === 1 ? "" : "s"}`])} />
            <Choice label="New labs last" value={week.rules.labPeriods} onChange={(v) => rule({ labPeriods: v })} options={numbers(n).map((v) => [v, `${v} period${v === 1 ? "" : "s"}`])} />
            <Choice label="A teacher's day" value={week.rules.teacherPerDay} onChange={(v) => rule({ teacherPerDay: v })} options={[[0, "No limit"], ...numbers(n).map((v): [number, string] => [v, `At most ${v} period${v === 1 ? "" : "s"}`])]} />
            <Choice label="A teacher, without a break" value={week.rules.teacherInRow} onChange={(v) => rule({ teacherInRow: v })} options={[[0, "No limit"], ...numbers(n).map((v): [number, string] => [v, `At most ${v} in a row`])]} />
            <Choice label="Seats needed in a room" value={Math.round(week.rules.seats * 100)} onChange={(v) => rule({ seats: v / 100 })} options={[...new Set([70, 75, 80, 85, 90, 95, 100, Math.round(week.rules.seats * 100)])].sort((a, b) => a - b).map((v) => [v, v === 100 ? "One for every student" : `For ${v}% of the class`])} />
          </div>
          <p className="text-xs text-slate-400">A teacher&apos;s own daily limit and free times are set under Faculty → Availability.</p>
        </section>
      </div>

      <aside className="space-y-4 self-start xl:sticky xl:top-28">
        <section className="rounded-lg border border-slate-700 bg-slate-900/60 p-4">
          <h2 className="mb-3 font-semibold text-white">Your week</h2>
          <div className="overflow-x-auto">
            <table className="w-full table-fixed border-separate border-spacing-1 text-center text-xs">
              <thead><tr><td className="w-28" />{days.map((d) => <th key={d} className="font-medium text-slate-300">{d.slice(0, 3)}</th>)}</tr></thead>
              <tbody>
                {columns.map((c) => (
                  <Fragment key={c.period}>
                    {c.breakBefore && <tr><td /><td colSpan={days.length} className="rounded bg-slate-800 py-0.5 text-slate-400">{c.breakBefore}</td></tr>}
                    <tr>
                      <th className="whitespace-nowrap pr-1 text-left font-normal text-slate-300">P{c.period} {c.start}–{c.end}</th>
                      {days.map((d, i) => {
                        const all = lastPeriod(week, i, 0) >= c.period
                        const some = !all && late && Math.max(week.days[i], week.lateDays[i]) >= c.period
                        return <td key={d} className={`h-6 rounded ${all ? "bg-blue-500/50" : some ? "bg-blue-500/20 text-blue-100" : "bg-slate-800/50"}`}>{some ? `Y${week.lateYears.join(",")}` : ""}</td>
                      })}
                    </tr>
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-2 text-xs text-slate-400">{week.days.reduce((a, b) => a + b, 0)} periods a week for each class</p>
        </section>
        {(problem || note) && <p role="status" className={`rounded-md border p-3 text-sm ${problem || !note?.ok ? "border-amber-500/40 bg-amber-500/10 text-amber-200" : "border-emerald-500/40 bg-emerald-500/10 text-emerald-200"}`}>{problem ?? note?.text}</p>}
        <div className="flex gap-2">
          <Button className="flex-1" disabled={busy || !!problem} onClick={save}>{busy ? <Loader2 className="animate-spin" /> : <Check />}Save</Button>
          <Button variant="outline" onClick={() => { setNote(null); setWeek(DEFAULT_WEEK); setLength(45) }}><RotateCcw />Standard week</Button>
        </div>
      </aside>
    </div>
  )
}

function Choice({ label, value, onChange, options }: { label: string; value: number; onChange: (v: number) => void; options: [number, string][] }) {
  return (
    <label className="block">{label}
      <select value={value} onChange={(e) => onChange(Number(e.target.value))} className={`mt-1 w-full ${FIELD}`}>{options.map(([v, text]) => <option key={v} value={v}>{text}</option>)}</select>
    </label>
  )
}

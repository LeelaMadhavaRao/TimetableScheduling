"use client"

import { useState } from "react"
import { Loader2, Plus, Trash2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { DAY_KINDS, type CollegeDay, type DayKind } from "@/lib/college-days"

const FIELD = "mt-1 h-9 w-full rounded-md border border-slate-600 bg-slate-900 px-2 text-sm text-white"
const STYLE: Record<DayKind, string> = { holiday: "bg-rose-500/20 text-rose-200", exams: "bg-amber-500/20 text-amber-200", event: "bg-sky-500/20 text-sky-200" }
const show = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" })

/** The three national holidays have fixed dates; everything else differs by state and year */
const NATIONAL: [string, string][] = [["01-26", "Republic Day"], ["08-15", "Independence Day"], ["10-02", "Gandhi Jayanti"]]

export function CalendarForm({ initial, today }: { initial: CollegeDay[]; today: string }) {
  const [days, setDays] = useState(initial)
  const [form, setForm] = useState({ kind: "holiday" as DayKind, name: "", from_date: "", to_date: "" })
  const [busy, setBusy] = useState<string | null>(null)
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null)
  const [past, setPast] = useState(false)

  const call = async (key: string, url: string, init: RequestInit, done: (r: { added?: number }) => string) => {
    setBusy(key)
    setNote(null)
    try {
      const r = await fetch(url, init)
      const body = await r.json()
      setNote({ ok: r.ok, text: r.ok ? done(body) : body.message })
      if (r.ok) setDays(body.days)
      return r.ok
    } catch {
      setNote({ ok: false, text: "No connection. Nothing was changed." })
      return false
    } finally {
      setBusy(null)
    }
  }
  const add = (key: string, list: object[], done: (r: { added?: number }) => string) =>
    call(key, "/api/college/days", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ days: list }) }, done)

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (await add("add", [form], (r) => (r.added ? `${form.name} added` : `${form.name} is already in the calendar`))) setForm({ ...form, name: "", from_date: "", to_date: "" })
  }
  const national = () => {
    const year = Number(today.slice(0, 4))
    const list = [year, year + 1]
      .flatMap((y) => NATIONAL.map(([d, name]) => ({ kind: "holiday", name, from_date: `${y}-${d}`, to_date: `${y}-${d}` })))
      .filter((d) => d.from_date >= today && d.from_date < `${year + 1}${today.slice(4)}`)
    add("national", list, (r) => `${r.added} holiday${r.added === 1 ? "" : "s"} added. Add festivals from your state's list.`)
  }

  const shown = days.filter((d) => past || d.to_date >= today)
  const months = [...new Set(shown.map((d) => d.from_date.slice(0, 7)))]

  return (
    <div className="grid gap-6 lg:grid-cols-[20rem_minmax(0,1fr)]">
      <form onSubmit={submit} className="space-y-3 self-start rounded-lg border border-slate-700 bg-slate-800/60 p-4">
        <h2 className="font-semibold text-white">Add a day</h2>
        <label className="block text-sm text-slate-300">Kind
          <select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value as DayKind })} className={FIELD}>
            {(Object.keys(DAY_KINDS) as DayKind[]).map((k) => <option key={k} value={k}>{DAY_KINDS[k].label} ({DAY_KINDS[k].hint.toLowerCase()})</option>)}
          </select>
        </label>
        <label className="block text-sm text-slate-300">Name<input required maxLength={100} placeholder={form.kind === "exams" ? "Mid-term exams" : form.kind === "event" ? "Sports day" : "Diwali"} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className={FIELD} /></label>
        <div className="grid grid-cols-2 gap-3">
          <label className="block text-sm text-slate-300">First day<input type="date" required value={form.from_date} onChange={(e) => setForm({ ...form, from_date: e.target.value, to_date: "" })} className={FIELD} /></label>
          <label className="block text-sm text-slate-300">Last day<input type="date" min={form.from_date} value={form.to_date || form.from_date} onChange={(e) => setForm({ ...form, to_date: e.target.value })} className={FIELD} /></label>
        </div>
        <Button type="submit" className="w-full" disabled={!!busy}>{busy === "add" ? <Loader2 className="animate-spin" /> : <Plus />}Add</Button>
        <Button type="button" variant="outline" className="w-full" disabled={!!busy} onClick={national}>{busy === "national" && <Loader2 className="animate-spin" />}Add national holidays</Button>
        {note && <p role="status" className={`text-sm ${note.ok ? "text-emerald-300" : "text-red-300"}`}>{note.text}</p>}
      </form>

      <section className="rounded-lg border border-slate-700 bg-slate-800/60 p-4">
        <div className="mb-3 flex items-center justify-between gap-2">
          <h2 className="font-semibold text-white">{past ? "All days" : "Coming up"}</h2>
          <label className="flex items-center gap-2 text-sm text-slate-300"><input type="checkbox" checked={past} onChange={(e) => setPast(e.target.checked)} className="accent-blue-600" />Show past days</label>
        </div>
        {shown.length === 0 ? <p className="py-8 text-center text-slate-400">No days yet. Add your holidays so cover and calendars skip them.</p> : months.map((m) => (
          <div key={m} className="mb-4">
            <h3 className="mb-1 text-sm font-medium text-slate-400">{new Date(`${m}-01T00:00:00Z`).toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" })}</h3>
            <ul className="divide-y divide-slate-700">
              {shown.filter((d) => d.from_date.startsWith(m)).map((d) => (
                <li key={d.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm">
                  <span className="w-48 shrink-0 text-slate-200">{show(d.from_date)}{d.to_date !== d.from_date && ` to ${show(d.to_date)}`}</span>
                  <span className="min-w-0 flex-1 text-white">{d.name}</span>
                  <span className={`rounded-full px-2 py-0.5 text-xs ${STYLE[d.kind]}`}>{DAY_KINDS[d.kind].label}</span>
                  <Button variant="ghost" size="icon-sm" aria-label={`Remove ${d.name}`} disabled={!!busy} onClick={() => call(d.id, `/api/college/days?id=${d.id}`, { method: "DELETE" }, () => `${d.name} removed`)}><Trash2 /></Button>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </section>
    </div>
  )
}

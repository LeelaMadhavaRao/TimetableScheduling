"use client"

import { useCallback, useEffect, useState } from "react"
import { CalendarOff, Loader2, UserCheck } from "lucide-react"
import { Button } from "@/components/ui/button"
import { useWeek } from "@/components/use-week"
import { startOf } from "@/lib/week-view"
import { morningEnd } from "@/supabase/functions/_shared/week"

interface LeaveItem {
  id: string
  from_date: string
  to_date: string
  start_period: number | null
  end_period: number | null
  reason: string | null
  status: "pending" | "approved" | "rejected"
}
interface CoverItem {
  id: string
  cover_date: string
  start_period: number
  end_period: number
  sections: { name: string } | null
  subjects: { name: string } | null
  classrooms: { name: string } | null
}

const FIELD = "mt-1 h-9 w-full rounded-md border border-slate-600 bg-slate-900 px-2 text-sm text-white"
const show = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" })
const STATUS = { pending: ["Waiting for approval", "text-amber-200"], approved: ["Approved", "text-emerald-300"], rejected: ["Declined", "text-red-300"] } as const

/** Leave requests and cover duties of the signed-in teacher */
export function FacultyLeave() {
  const week = useWeek()
  const [data, setData] = useState<{ enabled: boolean; leaves: LeaveItem[]; covers: CoverItem[] } | null>(null)
  const [form, setForm] = useState({ from: "", to: "", part: "day", reason: "" })
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null)

  const load = useCallback(async () => {
    const r = await fetch("/api/faculty/leave").catch(() => null)
    if (r?.ok) setData(await r.json())
  }, [])
  useEffect(() => {
    load()
  }, [load])

  const send = async (request: Promise<Response>) => {
    setBusy(true)
    setNote(null)
    try {
      const r = await request
      const result = await r.json()
      setNote({ ok: r.ok, text: result.message })
      if (r.ok) await load()
      return r.ok
    } catch {
      setNote({ ok: false, text: "No connection. Please try again." })
      return false
    } finally {
      setBusy(false)
    }
  }
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    const part = { day: [null, null], morning: [1, morningEnd(week)], afternoon: [morningEnd(week) + 1, week.periods.length] }[form.part]!
    const body = JSON.stringify({ from: form.from, to: form.to || form.from, startPeriod: part[0], endPeriod: part[1], reason: form.reason })
    if (await send(fetch("/api/faculty/leave", { method: "POST", headers: { "Content-Type": "application/json" }, body }))) setForm({ from: "", to: "", part: "day", reason: "" })
  }

  if (!data?.enabled) return null
  return (
    <div className="mt-8 grid gap-6 md:grid-cols-2">
      <section className="rounded-xl border border-slate-700 bg-slate-800/50 p-6">
        <h2 className="mb-3 flex items-center gap-2 font-semibold text-white"><UserCheck className="size-5 text-emerald-400" />Classes you are covering</h2>
        {data.covers.length === 0 ? <p className="text-sm text-slate-400">None at the moment.</p> : (
          <ul className="space-y-2">
            {data.covers.map((c) => (
              <li key={c.id} className="rounded-md border border-slate-600 bg-slate-900/50 p-3 text-sm">
                <p className="font-medium text-white">{show(c.cover_date)}, P{c.start_period}{c.end_period > c.start_period ? `–${c.end_period}` : ""} ({startOf(week, c.start_period)})</p>
                <p className="text-slate-300">{c.subjects?.name} · {c.sections?.name} · {c.classrooms?.name}</p>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="rounded-xl border border-slate-700 bg-slate-800/50 p-6">
        <h2 className="mb-3 flex items-center gap-2 font-semibold text-white"><CalendarOff className="size-5 text-amber-300" />Ask for leave</h2>
        <form onSubmit={submit} className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <label className="text-sm text-slate-300">First day<input type="date" required value={form.from} onChange={(e) => setForm({ ...form, from: e.target.value })} className={FIELD} /></label>
            <label className="text-sm text-slate-300">Last day<input type="date" min={form.from} value={form.to || form.from} onChange={(e) => setForm({ ...form, to: e.target.value })} className={FIELD} /></label>
          </div>
          <label className="block text-sm text-slate-300">Part of day
            <select value={form.part} onChange={(e) => setForm({ ...form, part: e.target.value })} className={FIELD}><option value="day">Whole day</option><option value="morning">Morning</option><option value="afternoon">Afternoon</option></select>
          </label>
          <label className="block text-sm text-slate-300">Reason (optional)<input maxLength={300} value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} className={FIELD} /></label>
          <Button type="submit" disabled={busy || !form.from}>{busy && <Loader2 className="animate-spin" />}Send request</Button>
          {note && <p role="status" className={`text-sm ${note.ok ? "text-emerald-300" : "text-red-300"}`}>{note.text}</p>}
        </form>
        {data.leaves.length > 0 && (
          <ul className="mt-4 space-y-2 border-t border-slate-700 pt-4">
            {data.leaves.map((l) => (
              <li key={l.id} className="flex items-center justify-between gap-2 text-sm">
                <span className="text-slate-200">{show(l.from_date)}{l.to_date !== l.from_date ? ` to ${show(l.to_date)}` : ""}{l.start_period ? `, P${l.start_period}–${l.end_period}` : ""}<span className={`block text-xs ${STATUS[l.status][1]}`}>{STATUS[l.status][0]}</span></span>
                {l.status === "pending" && <Button size="sm" variant="ghost" disabled={busy} onClick={() => send(fetch(`/api/faculty/leave?id=${l.id}`, { method: "DELETE" }))}>Withdraw</Button>}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}

"use client"

import { useCallback, useEffect, useState } from "react"
import { Check, ChevronLeft, ChevronRight, Copy, Loader2, Mail, UserCheck, UserX, Wand2, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { addDays } from "@/lib/cover"
import type { CoverDay, CoverNeed, Leave } from "@/lib/cover-server"
import { useWeek } from "@/components/use-week"
import { endOf, periodText as periods, startOf } from "@/lib/week-view"
import { morningEnd, WEEK_DAYS } from "@/supabase/functions/_shared/week"

interface Teacher {
  id: string
  label: string
}

const FIELD = "h-9 w-full rounded-md border border-slate-600 bg-slate-900 px-2 text-sm text-white"
const longDate = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" })
const shortDate = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" })
const span = (l: Leave) => `${l.from === l.to ? shortDate(l.from) : `${shortDate(l.from)} to ${shortDate(l.to)}`}${l.startPeriod ? `, ${periods(l.startPeriod, l.endPeriod!)}` : ""}`

export function CoverDesk({ teachers, today }: { teachers: Teacher[]; today: string }) {
  const week = useWeek()
  const [date, setDate] = useState(today)
  const [day, setDay] = useState<CoverDay | null>(null)
  const [busy, setBusy] = useState<string | null>("load")
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [form, setForm] = useState({ facultyId: "", to: "", part: "day", reason: "" })

  useEffect(() => {
    const abort = new AbortController()
    setBusy("load")
    setError(null)
    setMessage(null)
    fetch(`/api/cover?date=${date}`, { signal: abort.signal })
      .then(async (r) => {
        const body = await r.json()
        if (!r.ok) throw new Error(body.message)
        setDay(body)
        setBusy(null)
      })
      .catch((e) => {
        if (abort.signal.aborted) return
        setDay(null)
        setError(e.message)
        setBusy(null)
      })
    return () => abort.abort()
  }, [date])

  const act = useCallback(
    async (key: string, body: object): Promise<boolean> => {
      setBusy(key)
      setError(null)
      setMessage(null)
      try {
        const r = await fetch("/api/cover", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ date, ...body }) })
        const result = await r.json()
        if (!r.ok) {
          setError(result.message)
          return false
        }
        setDay(result)
        setMessage(result.message)
        return true
      } catch {
        setError("No connection. Nothing was changed.")
        return false
      } finally {
        setBusy(null)
      }
    },
    [date],
  )

  const addAbsence = async (e: React.FormEvent) => {
    e.preventDefault()
    const part = { day: [null, null], morning: [1, morningEnd(week)], afternoon: [morningEnd(week) + 1, week.periods.length] }[form.part]!
    const ok = await act("absent", { action: "absent", facultyId: form.facultyId, to: form.to || date, startPeriod: part[0], endPeriod: part[1], reason: form.reason })
    if (ok) setForm({ facultyId: "", to: "", part: "day", reason: "" })
  }

  const needs = day?.needs ?? []
  const open = needs.filter((n) => !n.cover)
  const untold = needs.filter((n) => n.cover && !n.cover.notified)

  const copyList = async () => {
    const text = [`Cover on ${longDate(date)}`, ...needs.map((n) => `${periods(n.startPeriod, n.endPeriod)} ${n.sectionName} ${n.subjectCode} (${n.roomName}): ${n.cover?.name ?? "NOT COVERED"}, for ${n.absentName}`)].join("\n")
    try {
      await navigator.clipboard.writeText(text)
      setMessage("List copied. Paste it into WhatsApp or an email.")
    } catch {
      setError("The browser did not allow copying")
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="icon" aria-label="Previous day" onClick={() => setDate(addDays(date, -1))}><ChevronLeft /></Button>
        <input type="date" aria-label="Date" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} className="h-9 rounded-md border border-slate-600 bg-slate-800 px-3 text-sm text-white" />
        <Button variant="outline" size="icon" aria-label="Next day" onClick={() => setDate(addDays(date, 1))}><ChevronRight /></Button>
        {date !== today && <Button variant="ghost" onClick={() => setDate(today)}>Today</Button>}
        <span className="text-slate-200">{longDate(date)}</span>
      </div>

      {error && <p role="alert" className="rounded-md border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-200">{error}</p>}
      {message && <p aria-live="polite" className="rounded-md border border-emerald-500/40 bg-emerald-500/10 p-3 text-sm text-emerald-200">{message}</p>}
      {busy === "load" && !day && <p className="flex items-center gap-2 text-slate-300"><Loader2 className="size-4 animate-spin" />Loading the day…</p>}

      {day?.closed && (
        <p className="rounded-md border border-sky-500/40 bg-sky-500/10 p-3 text-sm text-sky-100">
          {day.closed.kind === "holiday" ? "Holiday" : "Exams"}: {day.closed.name}. There are no classes on this day, so nobody needs cover.
        </p>
      )}

      {day && (
        <div className={`grid gap-5 lg:grid-cols-[20rem_minmax(0,1fr)] ${busy === "load" ? "opacity-50" : ""}`}>
          <div className="space-y-5">
            <form onSubmit={addAbsence} className="space-y-3 rounded-lg border border-slate-700 bg-slate-800/60 p-4">
              <h2 className="flex items-center gap-2 font-semibold text-white"><UserX className="size-4 text-amber-300" />Who is away?</h2>
              <label className="block text-sm text-slate-300">Teacher
                <select required value={form.facultyId} onChange={(e) => setForm({ ...form, facultyId: e.target.value })} className={`mt-1 ${FIELD}`}>
                  <option value="">Choose a teacher</option>
                  {teachers.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
                </select>
              </label>
              <div className="grid grid-cols-2 gap-3">
                <label className="block text-sm text-slate-300">Part of day
                  <select value={form.part} onChange={(e) => setForm({ ...form, part: e.target.value })} className={`mt-1 ${FIELD}`}>
                    <option value="day">Whole day</option><option value="morning">Morning</option><option value="afternoon">Afternoon</option>
                  </select>
                </label>
                <label className="block text-sm text-slate-300">Until
                  <input type="date" min={date} value={form.to || date} onChange={(e) => setForm({ ...form, to: e.target.value })} className={`mt-1 ${FIELD}`} />
                </label>
              </div>
              <label className="block text-sm text-slate-300">Reason (optional)
                <input value={form.reason} maxLength={300} onChange={(e) => setForm({ ...form, reason: e.target.value })} className={`mt-1 ${FIELD}`} />
              </label>
              <Button type="submit" className="w-full" disabled={!!busy || !form.facultyId}>{busy === "absent" && <Loader2 className="animate-spin" />}Mark as away</Button>
            </form>

            <section className="rounded-lg border border-slate-700 bg-slate-800/60 p-4">
              <h2 className="mb-2 font-semibold text-white">Away on this day</h2>
              {day.away.length === 0 ? <p className="text-sm text-slate-400">Nobody</p> : (
                <ul className="space-y-2">
                  {day.away.map((l) => (
                    <li key={l.id} className="flex items-start justify-between gap-2 text-sm">
                      <span><span className="text-white">{l.teacher}</span><span className="block text-xs text-slate-400">{span(l)}{l.reason ? ` · ${l.reason}` : ""}</span></span>
                      <Button variant="ghost" size="sm" disabled={!!busy} onClick={() => act(l.id, { action: "present", leaveId: l.id })}>Undo</Button>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {day.pending.length > 0 && (
              <section className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-4">
                <h2 className="mb-2 font-semibold text-white">Leave requests ({day.pending.length})</h2>
                <ul className="space-y-3">
                  {day.pending.map((l) => (
                    <li key={l.id} className="text-sm">
                      <p className="text-white">{l.teacher}</p>
                      <p className="mb-1.5 text-xs text-slate-300">{span(l)}{l.reason ? ` · ${l.reason}` : ""}</p>
                      <div className="flex gap-2">
                        <Button size="sm" disabled={!!busy} onClick={() => act(l.id, { action: "decide", leaveId: l.id, approve: true })}><Check />Approve</Button>
                        <Button size="sm" variant="outline" disabled={!!busy} onClick={() => act(l.id, { action: "decide", leaveId: l.id, approve: false })}><X />Decline</Button>
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>

          <section className="rounded-lg border border-slate-700 bg-slate-800/60 p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-semibold text-white">
                {needs.length === 0 ? "Classes to cover" : open.length === 0 ? `All ${needs.length} classes are covered` : `${open.length} of ${needs.length} classes need cover`}
              </h2>
              <div className="flex flex-wrap gap-2">
                {open.some((n) => n.suggestions.length > 0) && (
                  <Button size="sm" disabled={!!busy} onClick={() => act("all", { action: "assignAll" })}>{busy === "all" ? <Loader2 className="animate-spin" /> : <Wand2 />}Cover all with best choice</Button>
                )}
                {needs.length > 0 && <Button size="sm" variant="outline" onClick={copyList}><Copy />Copy list</Button>}
                {untold.length > 0 && (
                  <Button size="sm" variant="outline" disabled={!!busy} onClick={() => act("mail", { action: "notify" })}>{busy === "mail" ? <Loader2 className="animate-spin" /> : <Mail />}Email the teachers</Button>
                )}
              </div>
            </div>
            {needs.length === 0 ? (
              <p className="py-8 text-center text-slate-400">
                {day.closed ? "No classes on this day." : Math.max(week.days[day.day], week.lateDays[day.day]) === 0 ? `There are no classes on ${WEEK_DAYS[day.day]}.` : day.away.length > 0 ? "The teachers who are away have no published classes of your department on this day." : "Mark a teacher as away to see the classes that need someone."}
              </p>
            ) : (
              <ul className="space-y-3">{needs.map((n) => <Need key={n.key} need={n} busy={busy} act={act} />)}</ul>
            )}
            <p className="mt-4 text-xs text-slate-400">
              Only teachers who are free, available and would stay within 6 periods that day are suggested. Order: teaches the subject, teaches the class, same department; then fewest covers this week and lightest day. The weekly timetable does not change. Classes shown are those published for {WEEK_DAYS[day.day]}s.
            </p>
          </section>
        </div>
      )}
    </div>
  )
}

function Need({ need, busy, act }: { need: CoverNeed; busy: string | null; act: (key: string, body: object) => Promise<boolean> }) {
  const week = useWeek()
  const [picked, setPicked] = useState("")
  const choice = need.suggestions.find((s) => s.facultyId === picked) ?? need.suggestions[0]
  return (
    <li className={`rounded-lg border p-3 ${need.cover ? "border-emerald-500/40 bg-emerald-500/5" : "border-slate-600 bg-slate-900/50"}`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-48">
          <p className="font-medium text-white">{periods(need.startPeriod, need.endPeriod)} · {need.sectionName} · {need.subjectName}</p>
          <p className="text-xs text-slate-400">{startOf(week, need.startPeriod)}–{endOf(week, need.endPeriod)} · {need.roomName} · for {need.absentName}</p>
        </div>
        {need.cover ? (
          <div className="flex items-center gap-3">
            <p className="flex items-center gap-1.5 text-sm text-emerald-300"><UserCheck className="size-4" />{need.cover.name}{need.cover.notified && <span className="text-xs text-slate-400">(emailed)</span>}</p>
            <Button variant="ghost" size="sm" disabled={!!busy} onClick={() => act(need.key, { action: "unassign", coverId: need.cover!.id })}>Change</Button>
          </div>
        ) : choice ? (
          <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
            <div className="min-w-0 flex-1 sm:w-72">
              <select aria-label={`Teacher to cover ${need.sectionName} ${periods(need.startPeriod, need.endPeriod)}`} value={choice.facultyId} onChange={(e) => setPicked(e.target.value)} className={FIELD}>
                {need.suggestions.map((s, i) => <option key={s.facultyId} value={s.facultyId}>{i === 0 ? "★ " : ""}{s.name} ({s.code})</option>)}
              </select>
              <p className="mt-1 text-xs text-slate-300">{choice.reasons.join(" · ")}</p>
            </div>
            <Button size="sm" className="self-start" disabled={!!busy} onClick={() => act(need.key, { action: "assign", key: need.key, facultyId: choice.facultyId })}>{busy === need.key && <Loader2 className="animate-spin" />}Assign</Button>
          </div>
        ) : (
          <p className="text-sm text-amber-200">Nobody is free. Move the class under Checks → Repair.</p>
        )}
      </div>
    </li>
  )
}

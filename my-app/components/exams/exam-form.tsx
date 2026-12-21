"use client"

import { useState } from "react"
import { Loader2, Plus, Trash2, Wand2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { addDays } from "@/lib/cover"
import { readSetup, type ExamSetup } from "@/lib/exams"
import type { ExamChoices } from "@/lib/exams-server"
import { WEEK_DAYS } from "@/supabase/functions/_shared/week"

const FIELD = "h-9 rounded-md border border-slate-600 bg-slate-900 px-2 text-sm text-white"
const PANEL = "space-y-3 rounded-lg border border-slate-700 bg-slate-800/60 p-5"

interface Props {
  choices: ExamChoices
  today: string
  initial: { name: string; setup?: ExamSetup }
  busy: boolean
  error: string | null
  onPlan: (name: string, setup: ExamSetup) => void
  onCancel: () => void
}

export function ExamForm({ choices, today, initial, busy, error, onPlan, onCancel }: Props) {
  const [name, setName] = useState(initial.name)
  // Sensible defaults: classes, rooms and teachers of the department are ready, only dates are missing
  const [s, setS] = useState<ExamSetup>(
    initial.setup ?? {
      from: "", to: "", sessions: [{ name: "Morning", start: "09:30", end: "12:30" }], weekdays: [0, 1, 2, 3, 4, 5], sectionIds: choices.sections.map((x) => x.id),
      roomIds: choices.rooms.filter((r) => r.type === "theory").map((r) => r.id), invigilatorIds: choices.teachers.filter((t) => t.own).map((t) => t.id), without: [], seats: 0.5, perRoom: 1, onePerDay: true,
    },
  )
  const change = (patch: Partial<ExamSetup>) => setS({ ...s, ...patch })
  const toggle = <T,>(list: T[], x: T) => (list.includes(x) ? list.filter((y) => y !== x) : [...list, x])
  const papers = choices.papers.filter((p) => p.sectionIds.some((id) => s.sectionIds.includes(id)))
  const count = papers.filter((p) => !s.without.includes(p.key)).length
  const rooms = choices.rooms.filter((r) => s.roomIds.includes(r.id))
  const seats = rooms.reduce((n, r) => n + Math.max(1, Math.floor(r.capacity * s.seats)), 0)
  const students = choices.sections.filter((x) => s.sectionIds.includes(x.id)).reduce((n, x) => n + x.students, 0)
  const read = readSetup(s)
  const years = [...new Set(choices.sections.map((x) => x.year))]

  return (
    <form onSubmit={(e) => { e.preventDefault(); onPlan(name, s) }} className="space-y-5">
      <section className={PANEL}>
        <h2 className="font-semibold text-white">1. When</h2>
        <div className="flex flex-wrap items-end gap-4 text-sm text-slate-300">
          <label>Name<input required maxLength={100} placeholder="Mid-term exams" value={name} onChange={(e) => setName(e.target.value)} className={`mt-1 block w-56 ${FIELD}`} /></label>
          <label>First day<input type="date" required min={initial.setup ? undefined : today} value={s.from} onChange={(e) => change({ from: e.target.value, to: e.target.value && (!s.to || s.to < e.target.value) ? addDays(e.target.value, 13) : s.to })} className={`mt-1 block ${FIELD}`} /></label>
          <label>Last day<input type="date" required min={s.from} value={s.to} onChange={(e) => change({ to: e.target.value })} className={`mt-1 block ${FIELD}`} /></label>
        </div>
        <fieldset className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-slate-200">
          <legend className="sr-only">Days of the week with exams</legend>
          {WEEK_DAYS.map((d, i) => <label key={d} className="flex items-center gap-1.5"><input type="checkbox" checked={s.weekdays.includes(i)} onChange={() => change({ weekdays: toggle(s.weekdays, i).sort() })} className="accent-blue-600" />{d.slice(0, 3)}</label>)}
          <span className="text-slate-400">Holidays in the college calendar are skipped.</span>
        </fieldset>
        <ul className="space-y-2">
          {s.sessions.map((x, i) => {
            const set = (patch: object) => change({ sessions: s.sessions.map((y, j) => (j === i ? { ...y, ...patch } : y)) })
            return (
              <li key={i} className="flex flex-wrap items-center gap-2 text-sm text-slate-300">
                <input aria-label={`Name of session ${i + 1}`} value={x.name} maxLength={30} onChange={(e) => set({ name: e.target.value })} className={`w-32 ${FIELD}`} />
                <input type="time" required aria-label={`${x.name} starts`} value={x.start} onChange={(e) => set({ start: e.target.value })} className={FIELD} />to
                <input type="time" required aria-label={`${x.name} ends`} value={x.end} onChange={(e) => set({ end: e.target.value })} className={FIELD} />
                {s.sessions.length > 1 && <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove ${x.name}`} onClick={() => change({ sessions: s.sessions.filter((_, j) => j !== i) })}><Trash2 /></Button>}
              </li>
            )
          })}
        </ul>
        {s.sessions.length < 4 && <Button type="button" variant="outline" size="sm" onClick={() => change({ sessions: [...s.sessions, s.sessions.length === 1 ? { name: "Afternoon", start: "13:30", end: "16:30" } : { name: `Session ${s.sessions.length + 1}`, start: "17:00", end: "19:00" }] })}><Plus />Add a session</Button>}
      </section>

      <section className={PANEL}>
        <h2 className="font-semibold text-white">2. Who and what</h2>
        {years.map((y) => (
          <div key={y} className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-slate-200">
            <span className="w-14 text-slate-400">Year {y}</span>
            {choices.sections.filter((x) => x.year === y).map((x) => <label key={x.id} className="flex items-center gap-1.5"><input type="checkbox" checked={s.sectionIds.includes(x.id)} onChange={() => change({ sectionIds: toggle(s.sectionIds, x.id) })} className="accent-blue-600" />{x.name}</label>)}
          </div>
        ))}
        <details>
          <summary className="cursor-pointer text-sm text-slate-200">{count} paper{count === 1 ? "" : "s"}: leave some out</summary>
          <div className="mt-2 grid gap-1 text-sm text-slate-200 sm:grid-cols-2">
            {papers.map((p) => <label key={p.key} className="flex items-center gap-1.5"><input type="checkbox" checked={!s.without.includes(p.key)} onChange={() => change({ without: toggle(s.without, p.key) })} className="accent-blue-600" />{p.name} <span className="text-slate-400">{p.code}</span></label>)}
          </div>
        </details>
        <label className="flex items-center gap-2 text-sm text-slate-200"><input type="checkbox" checked={s.onePerDay} onChange={(e) => change({ onePerDay: e.target.checked })} className="accent-blue-600" />At most one exam a day for each class</label>
      </section>

      <section className={PANEL}>
        <h2 className="font-semibold text-white">3. Rooms and invigilators</h2>
        <div className="flex flex-wrap gap-4 text-sm text-slate-300">
          <label>Seating<select value={s.seats} onChange={(e) => change({ seats: Number(e.target.value) })} className={`mt-1 block ${FIELD}`}><option value={0.5}>Every other seat</option><option value={0.33}>One seat in three</option><option value={1}>Every seat</option></select></label>
          <label>Invigilators in each room<select value={s.perRoom} onChange={(e) => change({ perRoom: Number(e.target.value) })} className={`mt-1 block ${FIELD}`}><option>1</option><option>2</option></select></label>
        </div>
        <p className="text-sm text-slate-300">{rooms.length} rooms give {seats} seats at a time for {students} students.</p>
        <Picker title={`Rooms (${s.roomIds.length})`} items={choices.rooms.map((r) => ({ id: r.id, label: `${r.name} (${r.capacity})${r.type === "lab" ? ", lab" : ""}` }))} chosen={s.roomIds} onChange={(roomIds) => change({ roomIds })} />
        <Picker title={`Invigilators (${s.invigilatorIds.length})`} items={choices.teachers.map((t) => ({ id: t.id, label: t.own ? t.name : `${t.name} (other department)` }))} chosen={s.invigilatorIds} onChange={(invigilatorIds) => change({ invigilatorIds })} />
      </section>

      {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={busy || "message" in read || count === 0}>{busy ? <Loader2 className="animate-spin" /> : <Wand2 />}{initial.setup ? "Plan again" : "Plan the exams"}</Button>
        <Button type="button" variant="outline" onClick={onCancel}>Cancel</Button>
        {initial.setup && <span className="text-sm text-slate-400">Dates moved by hand are planned anew.</span>}
        {"message" in read && s.from && <span className="text-sm text-amber-200">{read.message}</span>}
      </div>
    </form>
  )
}

function Picker({ title, items, chosen, onChange }: { title: string; items: { id: string; label: string }[]; chosen: string[]; onChange: (ids: string[]) => void }) {
  return (
    <details>
      <summary className="cursor-pointer text-sm text-slate-200">{title}</summary>
      <div className="mt-2 flex gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={() => onChange(items.map((i) => i.id))}>All</Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => onChange([])}>None</Button>
      </div>
      <div className="mt-1 grid max-h-60 gap-1 overflow-y-auto text-sm text-slate-200 sm:grid-cols-2 lg:grid-cols-3">
        {items.map((i) => <label key={i.id} className="flex items-center gap-1.5"><input type="checkbox" checked={chosen.includes(i.id)} onChange={(e) => onChange(e.target.checked ? [...chosen, i.id] : chosen.filter((x) => x !== i.id))} className="accent-blue-600" />{i.label}</label>)}
      </div>
    </details>
  )
}

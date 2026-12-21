"use client"

import { useState } from "react"
import { Loader2, Plus, Trash2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import type { GroupsData } from "@/lib/groups-server"
import { batchName, batchSessions, type ClassGroup } from "@/supabase/functions/_shared/linked"

export type GroupDraft = ClassGroup
const FIELD = "h-9 w-full rounded-md border border-slate-600 bg-slate-900 px-2 text-sm text-white"
const TITLE = { batches: "Lab batches", combined: "Combined class" }
const HINT = {
  batches: "Every batch visits every lab once a week.",
  combined: "One teacher teaches all these classes at once, in a room big enough for everyone.",
}
const numbers = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i)

export function GroupForm({ draft, data, onClose, save }: { draft: GroupDraft; data: GroupsData; onClose: () => void; save: (g: GroupDraft) => Promise<string | null> }) {
  const [g, setG] = useState(draft)
  const [named, setNamed] = useState(!!draft.id)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const batches = g.kind === "batches"
  const sections = data.sections.filter((s) => g.sectionIds.includes(s.id))
  const subjectOf = (id: string) => data.subjects.find((s) => s.id === id)

  /** The teacher who already teaches this subject to one of the classes, else its first teacher who is free here */
  const teacherFor = (subjectId: string, ids: string[], taken: string[]) => {
    const own = data.sections.filter((s) => ids.includes(s.id)).map((s) => s.subjects[subjectId])
    return [...own, ...(subjectOf(subjectId)?.teachers ?? [])].find((t) => t && !taken.includes(t)) ?? ""
  }
  const suggestName = (x: GroupDraft) => {
    const classes = data.sections.filter((s) => x.sectionIds.includes(s.id)).map((s) => s.name).join(" + ")
    if (!classes) return ""
    return x.kind === "combined" ? [subjectOf(x.options[0]?.subjectId)?.name, classes].filter(Boolean).join(", ") : `Labs, ${classes}`
  }
  const change = (patch: Partial<GroupDraft>) => {
    setError(null)
    const next = { ...g, ...patch }
    setG(named ? next : { ...next, name: suggestName(next).slice(0, 80) })
  }
  const options = (list: { subjectId: string; facultyId?: string }[], sectionIds = g.sectionIds) => {
    const taken: string[] = []
    return list.map((o) => {
      const facultyId = o.facultyId || teacherFor(o.subjectId, sectionIds, taken)
      taken.push(facultyId)
      return { ...o, facultyId, roomType: subjectOf(o.subjectId)?.type ?? "theory" }
    })
  }
  /** Choosing classes fills in what follows from them */
  const pickSections = (sectionIds: string[]) => {
    if (batches) {
      const labs = data.subjects.filter((s) => s.type === "lab" && data.sections.find((x) => x.id === sectionIds[0])?.subjects[s.id])
      return change({ sectionIds, options: options(labs.map((s) => ({ subjectId: s.id })), sectionIds), ...(labs[0] ? { length: Math.min(labs[0].periods, data.week.periods.length) } : {}) })
    }
    change({ sectionIds })
  }
  const pickSubject = (i: number, subjectId: string) => {
    const s = subjectOf(subjectId)
    const list = g.options.map((o, j) => (j === i ? { subjectId } : o))
    change({ options: options(list), ...(i === 0 && s && !batches ? (s.type === "lab" ? { sessions: 1, length: s.periods } : { sessions: Math.min(12, s.periods), length: 1 }) : {}) })
  }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    const problem = await save(g)
    setBusy(false)
    if (problem) setError(problem)
    else onClose()
  }

  // Subjects the chosen classes already have come first
  const has = new Set(sections.flatMap((s) => Object.keys(s.subjects)))
  const choices = data.subjects.filter((s) => !batches || s.type === "lab")
  const years = [...new Set(data.sections.map((s) => s.year))]
  const n = batches ? batchSessions(g.batches, g.options.length) : g.sessions
  const students = sections.reduce((a, s) => a + s.students, 0)

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>{TITLE[g.kind]}</DialogTitle>
            <DialogDescription>{HINT[g.kind]}</DialogDescription>
          </DialogHeader>

          {batches ? (
            <div className="grid grid-cols-2 gap-3">
              <label className="text-sm text-slate-300">Class
                <select required value={g.sectionIds[0] ?? ""} onChange={(e) => pickSections(e.target.value ? [e.target.value] : [])} className={`mt-1 ${FIELD}`}>
                  <option value="">Choose a class</option>
                  {data.sections.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.students} students)</option>)}
                </select>
              </label>
              <label className="text-sm text-slate-300">Batches
                <select value={g.batches} onChange={(e) => change({ batches: Number(e.target.value) })} className={`mt-1 ${FIELD}`}>{numbers(2, 6).map((b) => <option key={b} value={b}>{b}{students > 0 ? ` (about ${Math.ceil(students / b)} students each)` : ""}</option>)}</select>
              </label>
            </div>
          ) : (
            <fieldset>
              <legend className="mb-1 text-sm text-slate-300">Classes</legend>
              <div className="max-h-40 space-y-2 overflow-y-auto rounded-md border border-slate-700 p-3">
                {years.map((y) => (
                  <div key={y} className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-slate-200">
                    <span className="w-14 text-xs text-slate-400">Year {y}</span>
                    {data.sections.filter((s) => s.year === y).map((s) => (
                      <label key={s.id} className="flex items-center gap-1.5"><input type="checkbox" checked={g.sectionIds.includes(s.id)} onChange={(e) => pickSections(e.target.checked ? [...g.sectionIds, s.id] : g.sectionIds.filter((x) => x !== s.id))} className="accent-blue-600" />{s.name}</label>
                    ))}
                  </div>
                ))}
              </div>
            </fieldset>
          )}

          <div>
            <p className="mb-1 text-sm text-slate-300">{batches ? "Labs the batches rotate round" : "Subject and teacher"}</p>
            <ul className="space-y-2">
              {(g.options.length > 0 ? g.options : [{ subjectId: "", facultyId: "", roomType: "theory" as const }]).map((o, i) => {
                const s = subjectOf(o.subjectId)
                return (
                  <li key={i} className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
                    <select required aria-label={`Subject ${i + 1}`} value={o.subjectId} onChange={(e) => (g.options.length === 0 ? change({ options: options([{ subjectId: e.target.value }]), ...first(subjectOf(e.target.value), batches) }) : pickSubject(i, e.target.value))} className={FIELD}>
                      <option value="">Choose a subject</option>
                      {has.size > 0 && <optgroup label="Subjects of these classes">{choices.filter((c) => has.has(c.id)).map((c) => <option key={c.id} value={c.id}>{c.name} ({c.code})</option>)}</optgroup>}
                      <optgroup label={has.size > 0 ? "Other subjects" : "Subjects"}>{choices.filter((c) => !has.has(c.id)).map((c) => <option key={c.id} value={c.id}>{c.name} ({c.code})</option>)}</optgroup>
                    </select>
                    <select required aria-label={`Teacher ${i + 1}`} value={o.facultyId} disabled={!s} onChange={(e) => change({ options: g.options.map((x, j) => (j === i ? { ...x, facultyId: e.target.value } : x)) })} className={FIELD}>
                      <option value="">Choose a teacher</option>
                      {s && s.teachers.length > 0 && <optgroup label="Teaches this subject">{data.teachers.filter((t) => s.teachers.includes(t.id)).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</optgroup>}
                      <optgroup label="Other teachers">{data.teachers.filter((t) => !s?.teachers.includes(t.id)).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</optgroup>
                    </select>
                    {batches && <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove lab ${i + 1}`} disabled={g.options.length < 2} onClick={() => change({ options: g.options.filter((_, j) => j !== i) })}><Trash2 /></Button>}
                  </li>
                )
              })}
            </ul>
            {batches && g.options.length > 0 && g.options.length < 12 && <Button type="button" variant="outline" size="sm" className="mt-2" onClick={() => change({ options: [...g.options, { subjectId: "", facultyId: "", roomType: "lab" }] })}><Plus />Add a lab</Button>}
          </div>

          <div className="grid grid-cols-2 gap-3">
            {!batches && <label className="text-sm text-slate-300">Sessions a week<select value={g.sessions} onChange={(e) => change({ sessions: Number(e.target.value) })} className={`mt-1 ${FIELD}`}>{numbers(1, 12).map((x) => <option key={x}>{x}</option>)}</select></label>}
            <label className="text-sm text-slate-300">Periods in a session<select value={g.length} onChange={(e) => change({ length: Number(e.target.value) })} className={`mt-1 ${FIELD}`}>{numbers(1, Math.min(8, data.week.periods.length)).map((x) => <option key={x}>{x}</option>)}</select></label>
            <label className={`text-sm text-slate-300 ${batches ? "" : "col-span-2"}`}>Name<input required maxLength={80} value={g.name} onChange={(e) => { setNamed(true); setG({ ...g, name: e.target.value }) }} className={`mt-1 ${FIELD}`} /></label>
          </div>

          {batches && g.options.length > 0 && g.options.every((o) => o.subjectId) && (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs text-slate-200">
                <caption className="mb-1 text-left text-sm text-slate-300">The week of each batch</caption>
                <thead><tr><th />{numbers(1, n).map((s) => <th key={s} className="px-2 py-1 font-medium">Session {s}</th>)}</tr></thead>
                <tbody>{numbers(0, g.batches - 1).map((b) => <tr key={b} className="border-t border-slate-700"><th className="py-1 pr-2 font-medium">{batchName(b)}</th>{numbers(0, n - 1).map((s) => <td key={s} className="px-2 py-1">{subjectOf(g.options[(b + s) % n]?.subjectId)?.code ?? <span className="text-slate-500">free</span>}</td>)}</tr>)}</tbody>
              </table>
            </div>
          )}
          {g.kind === "combined" && students > 0 && <p className="text-xs text-slate-400">Needs a room with {Math.floor(students * data.week.rules.seats)} seats for {students} students.</p>}
          <p className="text-xs text-slate-400">These classes replace the same subjects in the normal list. Timetables you already have do not change until you generate or edit them.</p>
          {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={busy || g.sectionIds.length === 0}>{busy && <Loader2 className="animate-spin" />}Save</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/** Sessions that follow from the first subject: a lab in one block, theory one period at a time */
const first = (s: { type: string; periods: number } | undefined, batches: boolean): Partial<GroupDraft> =>
  !s || batches ? {} : s.type === "lab" ? { sessions: 1, length: Math.min(8, s.periods) } : { sessions: Math.min(12, s.periods), length: 1 }

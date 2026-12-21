"use client"

import { useCallback, useEffect, useState } from "react"
import { ChevronLeft, Eye, EyeOff, Loader2, Pencil, Plus, Printer, Trash2, TriangleAlert } from "lucide-react"
import { ExamForm } from "@/components/exams/exam-form"
import { ExamTables } from "@/components/exams/exam-tables"
import { Button } from "@/components/ui/button"
import { readable, readSitting, type ExamSetup } from "@/lib/exams"
import type { ExamChoices, ExamRow } from "@/lib/exams-server"

type Listed = { id: string; name: string; is_published: boolean; from: string; to: string }
type Detail = { exam: ExamRow; options: Record<string, { at: string; problem: string | null }[]> }

export function ExamDesk({ today }: { today: string }) {
  const [list, setList] = useState<Listed[] | null>(null)
  const [choices, setChoices] = useState<ExamChoices | null>(null)
  const [open, setOpen] = useState<Detail | null>(null)
  const [form, setForm] = useState<{ id?: string; name: string; setup?: ExamSetup } | null>(null)
  const [busy, setBusy] = useState<string | null>("load")
  const [error, setError] = useState<string | null>(null)

  const call = useCallback(async (key: string, url: string, init?: RequestInit) => {
    setBusy(key)
    setError(null)
    try {
      const r = await fetch(url, init)
      const body = await r.json()
      if (!r.ok) {
        setError(body.message)
        return null
      }
      return body
    } catch {
      setError("No connection. Nothing was changed.")
      return null
    } finally {
      setBusy(null)
    }
  }, [])
  const load = useCallback(async () => {
    const r = await call("load", "/api/department/exams")
    if (!r) return
    setList(r.exams)
    setChoices(r.choices)
  }, [call])
  useEffect(() => {
    load()
  }, [load])
  const post = async (key: string, body: object) => {
    const r = await call(key, "/api/department/exams", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
    if (r) setOpen(r)
    return !!r
  }

  const alert = error && <p role="alert" className="rounded-md border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-200 print:hidden">{error}</p>
  if (!list || !choices) return alert || <p className="flex items-center gap-2 text-slate-300"><Loader2 className="size-4 animate-spin" />Loading…</p>

  if (form) {
    return (
      <ExamForm choices={choices} today={today} initial={form} busy={busy === "plan"} error={error} onCancel={() => { setForm(null); setError(null) }}
        onPlan={async (name, setup) => { if (await post("plan", { action: "plan", id: form.id, name, setup })) setForm(null) }} />
    )
  }

  if (open) {
    const { exam } = open
    return (
      <div className="space-y-5">
        <div className="flex flex-wrap items-center gap-2 print:hidden">
          <Button variant="ghost" size="sm" onClick={() => { setOpen(null); load() }}><ChevronLeft />All exams</Button>
          <h2 className="mr-auto text-xl font-semibold text-white">{exam.name} <span className={`ml-1 rounded-full px-2 py-0.5 align-middle text-xs font-normal ${exam.is_published ? "bg-emerald-500/20 text-emerald-200" : "bg-slate-700 text-slate-200"}`}>{exam.is_published ? "Published" : "Draft"}</span></h2>
          <Button variant="outline" size="sm" disabled={!!busy} onClick={() => setForm({ id: exam.id, name: exam.name, setup: exam.setup })}><Pencil />Change and plan again</Button>
          <Button variant="outline" size="sm" onClick={() => window.print()}><Printer />Print</Button>
          <Button size="sm" disabled={!!busy} onClick={() => (exam.is_published || exam.plan.problems.length === 0 || confirm(`This plan still has ${exam.plan.problems.length} point(s) to check. Publish anyway?`)) && post("publish", { action: "publish", id: exam.id, on: !exam.is_published })}>{busy === "publish" ? <Loader2 className="animate-spin" /> : exam.is_published ? <EyeOff /> : <Eye />}{exam.is_published ? "Unpublish" : "Publish"}</Button>
        </div>
        {alert}
        {exam.plan.problems.length > 0 && (
          <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-4 text-sm text-amber-100 print:hidden">
            <p className="mb-1 flex items-center gap-2 font-medium"><TriangleAlert className="size-4" />To check</p>
            <ul className="list-disc space-y-0.5 pl-6">{exam.plan.problems.map((p) => <li key={p}>{p}</li>)}</ul>
          </div>
        )}
        {exam.is_published && <p className="text-sm text-slate-300 print:hidden">Students see this on your shared timetable link. Invigilators see their duties in the teacher portal. If regular classes stop, ask your college administrator to mark these dates as Exams in the calendar.</p>}
        <ExamTables plan={exam.plan} title={exam.name} full
          move={(paper) => (
            <select aria-label={`Move ${paper.name}`} disabled={!!busy} value={exam.plan.assign[paper.key] ?? ""} className="h-8 max-w-52 rounded-md border border-slate-600 bg-slate-900 px-1 text-xs text-white print:hidden"
              onChange={(e) => {
                const o = open.options[paper.key].find((x) => x.at === e.target.value)
                if (o && (!o.problem || confirm(`${o.problem}. Move ${paper.name} there anyway?`))) post(paper.key, { action: "move", id: exam.id, paper: paper.key, at: o.at, anyway: !!o.problem })
              }}>
              <option value="" disabled>Choose a date</option>
              {(open.options[paper.key] ?? []).map((o) => {
                const s = readSitting(o.at)
                return <option key={o.at} value={o.at}>{readable(s.date)} {exam.setup.sessions.length > 1 ? exam.setup.sessions[s.session].name : ""}{o.problem && o.at !== exam.plan.assign[paper.key] ? ` (${o.problem})` : ""}</option>
              })}
            </select>
          )} />
      </div>
    )
  }

  return (
    <div className="space-y-4">
      {alert}
      <Button onClick={() => setForm({ name: "" })}><Plus />Plan exams</Button>
      {list.length === 0 ? (
        <p className="rounded-lg border border-dashed border-slate-600 p-8 text-center text-slate-300">No exam timetables yet.</p>
      ) : (
        <ul className="space-y-2">
          {list.map((e) => (
            <li key={e.id} className="flex flex-wrap items-center gap-3 rounded-lg border border-slate-700 bg-slate-800/60 p-4">
              <button type="button" className="flex-1 text-left" onClick={async () => { const r = await call(e.id, `/api/department/exams?id=${e.id}`); if (r) setOpen(r) }}>
                <span className="block font-medium text-white">{e.name}</span>
                <span className="text-sm text-slate-400">{readable(e.from)} to {readable(e.to)} · {e.is_published ? "Published" : "Draft"}</span>
              </button>
              {busy === e.id && <Loader2 className="size-4 animate-spin text-slate-300" />}
              <Button variant="ghost" size="icon-sm" aria-label={`Delete ${e.name}`} disabled={!!busy} onClick={async () => { if (confirm(`Delete "${e.name}"?${e.is_published ? " Students and teachers will no longer see it." : ""}`) && (await call(e.id, `/api/department/exams?id=${e.id}`, { method: "DELETE" }))) load() }}><Trash2 /></Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

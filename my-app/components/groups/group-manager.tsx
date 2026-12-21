"use client"

import { useEffect, useState } from "react"
import { Combine, FlaskConical, Loader2, Pencil, Plus, Trash2 } from "lucide-react"
import { GroupForm, type GroupDraft } from "@/components/groups/group-form"
import { Button } from "@/components/ui/button"
import type { GroupsData } from "@/lib/groups-server"
import { sessionsOf, type GroupKind } from "@/supabase/functions/_shared/linked"

type Group = GroupsData["groups"][number]

const KINDS: Record<GroupKind, { label: string; text: string; example: string; icon: typeof Combine }> = {
  batches: { label: "Lab batches", text: "Split a class so small batches rotate round several labs at the same time.", example: "Batch 1 in DBMS Lab while Batch 2 is in OS Lab", icon: FlaskConical },
  combined: { label: "Combined class", text: "Several classes sit together in one room with one teacher.", example: "CSE-A and CSE-B have Environmental Science together", icon: Combine },
}

export function GroupManager() {
  const [data, setData] = useState<GroupsData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [form, setForm] = useState<GroupDraft | null>(null)

  const call = async (key: string, init?: RequestInit, query = ""): Promise<string | null> => {
    setBusy(key)
    setError(null)
    try {
      const r = await fetch(`/api/department/groups${query}`, init)
      const body = await r.json()
      if (!r.ok) return body.message
      setData(body)
      return null
    } catch {
      return "No connection. Nothing was changed."
    } finally {
      setBusy(null)
    }
  }
  const post = (key: string, body: object) => call(key, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
  useEffect(() => {
    call("load").then(setError)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  if (!data) return error ? <p role="alert" className="rounded-md border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-200">{error}</p> : <p className="flex items-center gap-2 text-slate-300"><Loader2 className="size-4 animate-spin" />Loading…</p>

  const start = (kind: GroupKind): GroupDraft => ({ id: "", kind, name: "", sectionIds: [], sessions: 3, length: kind === "batches" ? data.week.rules.labPeriods : 1, batches: 2, options: [] })

  return (
    <div className="space-y-6">
      {error && <p role="alert" className="rounded-md border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-200">{error}</p>}
      <div className="grid gap-4 md:grid-cols-2">
        {(Object.keys(KINDS) as GroupKind[]).map((k) => {
          const { label, text, example, icon: Icon } = KINDS[k]
          return (
            <div key={k} className="flex flex-col rounded-lg border border-slate-700 bg-slate-800/60 p-4">
              <h2 className="flex items-center gap-2 font-semibold text-white"><Icon className="size-4 text-blue-300" />{label}</h2>
              <p className="mt-1 text-sm text-slate-300">{text}</p>
              <p className="mb-3 mt-1 text-xs text-slate-400">{example}</p>
              <Button size="sm" className="mt-auto self-start" onClick={() => setForm(start(k))}><Plus />Add</Button>
            </div>
          )
        })}
      </div>
      {data.groups.length === 0 ? (
        <p className="rounded-lg border border-dashed border-slate-600 p-8 text-center text-slate-300">No groups yet. If every class has its own teacher and room for every subject, you do not need any.</p>
      ) : (
        <ul className="space-y-3">
          {data.groups.map((g) => (
            <GroupCard key={g.id} group={g} data={data} busy={busy} onEdit={() => setForm(g)}
              onDelete={() => confirm(`Delete "${g.name}"? Its classes become ordinary classes again.`) && call(g.id, { method: "DELETE" }, `?id=${g.id}`).then(setError)}
            />
          ))}
        </ul>
      )}
      {form && <GroupForm draft={form} data={data} onClose={() => setForm(null)} save={(group) => post("save", { action: "save", group })} />}
    </div>
  )
}

function GroupCard({ group: g, data, busy, onEdit, onDelete }: { group: Group; data: GroupsData; busy: string | null; onEdit: () => void; onDelete: () => void }) {
  const subject = (id: string) => data.subjects.find((s) => s.id === id)?.name ?? "Deleted subject"
  const teacher = (id: string) => data.teachers.find((t) => t.id === id)?.name ?? "no teacher"
  const sections = g.sectionIds.map((id) => data.sections.find((s) => s.id === id))
  const n = sessionsOf(g)
  return (
    <li className="rounded-lg border border-slate-700 bg-slate-800/60 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="font-semibold text-white">{g.name} <span className="ml-1 rounded-full bg-slate-700 px-2 py-0.5 text-xs font-normal text-slate-200">{KINDS[g.kind].label}</span></h3>
          <p className="text-sm text-slate-300">{sections.map((s) => s?.name ?? "Deleted class").join(" + ")} · {n} session{n === 1 ? "" : "s"} a week of {g.length} period{g.length === 1 ? "" : "s"}{g.kind === "batches" && ` · ${g.batches} batches`}</p>
        </div>
        <div className="flex gap-1">
          <Button variant="ghost" size="sm" onClick={onEdit}><Pencil />Change</Button>
          <Button variant="ghost" size="icon-sm" aria-label={`Delete ${g.name}`} disabled={!!busy} onClick={onDelete}>{busy === g.id ? <Loader2 className="animate-spin" /> : <Trash2 />}</Button>
        </div>
      </div>
      <ul className="mt-2 grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
        {g.options.map((o) => <li key={o.subjectId} className="flex justify-between gap-3 text-slate-200"><span>{subject(o.subjectId)} <span className="text-slate-400">· {teacher(o.facultyId)}</span></span></li>)}
      </ul>
    </li>
  )
}

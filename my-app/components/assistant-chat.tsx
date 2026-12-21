"use client"

import Link from "next/link"
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react"
import { Check, Loader2, MessageCircle, RotateCcw, Send, Square, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import type { AssistantEvent } from "@/lib/assistant/chat"
import type { Proposal, WorkingOn } from "@/lib/assistant/tools"

interface Card extends Proposal {
  state: "open" | "applying" | "done" | "dismissed"
  result?: string
  jobId?: string
}
interface Entry {
  id: number
  role: "user" | "assistant"
  text: string
  steps: string[]
  cards: Card[]
  error?: string
  /** How it was answered, shown small under the answer */
  how?: string
}

const QUICK = [
  { id: "overview", label: "How do we stand?" },
  { id: "problems", label: "What should I fix?" },
  { id: "today", label: "Who needs cover today?" },
  { id: "workload", label: "Who teaches most?" },
  { id: "feasible", label: "Can everything be scheduled?" },
]
const EXAMPLES = ["Move Monday's first class of my first section to a better time", "What happens if one of our labs is closed on Fridays?", "Which rooms with 60 seats are free on Wednesday P3?"]

/** The little markdown the assistant writes: lists, bold, links inside the app */
function Rich({ text }: { text: string }) {
  const inline = (line: string): ReactNode[] =>
    line.split(/(\*\*[^*]+\*\*|\[[^\]]+\]\(\/[^)\s]*\))/g).map((part, i) => {
      const link = /^\[([^\]]+)\]\((\/(?!\/)[^)\s]*)\)$/.exec(part)
      if (link) return <Link key={i} href={link[2]} className="text-blue-300 underline underline-offset-2">{link[1]}</Link>
      return part.startsWith("**") && part.endsWith("**") && part.length > 4 ? <strong key={i} className="text-white">{part.slice(2, -2)}</strong> : <Fragment key={i}>{part}</Fragment>
    })
  const blocks: { list: boolean; lines: string[] }[] = []
  for (const line of text.split("\n")) {
    const item = /^\s*(?:[-*•]|\d+\.)\s+/.exec(line)
    const last = blocks[blocks.length - 1]
    if (!line.trim()) blocks.push({ list: false, lines: [] })
    else if (last && last.list === !!item && last.lines.length > 0) last.lines.push(item ? line.slice(item[0].length) : line)
    else blocks.push({ list: !!item, lines: [item ? line.slice(item[0].length) : line] })
  }
  return (
    <div className="space-y-2 text-slate-100">
      {blocks.filter((b) => b.lines.length > 0).map((b, i) =>
        b.list ? <ul key={i} className="list-disc space-y-1 pl-5">{b.lines.map((l, j) => <li key={j}>{inline(l)}</li>)}</ul> : <p key={i}>{b.lines.map((l, j) => <Fragment key={j}>{j > 0 && <br />}{inline(l)}</Fragment>)}</p>,
      )}
    </div>
  )
}

let counter = 0

export function AssistantChat() {
  const [timetables, setTimetables] = useState<WorkingOn[]>([])
  const [jobId, setJobId] = useState<string | null>(null)
  const [entries, setEntries] = useState<Entry[]>([])
  const [draft, setDraft] = useState("")
  const [busy, setBusy] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const stop = useRef<AbortController | null>(null)
  const end = useRef<HTMLDivElement>(null)

  const load = async (choose?: string) => {
    try {
      const r = await fetch("/api/assistant")
      const body = await r.json()
      if (!r.ok) return setLoadError(body.message)
      setTimetables(body.timetables)
      setJobId(choose ?? body.working)
    } catch {
      setLoadError("No connection. Reload the page.")
    }
  }
  useEffect(() => {
    load()
    return () => stop.current?.abort()
  }, [])
  useEffect(() => {
    end.current?.scrollIntoView({ behavior: "smooth", block: "nearest" })
  }, [entries])

  const change = (id: number, patch: (e: Entry) => Partial<Entry>) => setEntries((list) => list.map((e) => (e.id === id ? { ...e, ...patch(e) } : e)))
  const open = (question: string): number => {
    const id = ++counter
    setEntries((list) => [...list, { id: -id, role: "user", text: question, steps: [], cards: [] }, { id, role: "assistant", text: "", steps: [], cards: [] }])
    setBusy(true)
    return id
  }

  const ask = async (question: string) => {
    if (!question.trim() || busy) return
    setDraft("")
    const id = open(question)
    const abort = (stop.current = new AbortController())
    // What became of earlier suggestions belongs to the conversation
    const history = entries
      .filter((e) => e.text || e.cards.length > 0)
      .map((e) => ({ role: e.role, text: [e.text, ...e.cards.map((c) => `(Card "${c.title}: ${c.details[0]}" ${c.state === "done" ? "was applied" : c.state === "dismissed" ? "was dismissed" : "was not applied"})`)].filter(Boolean).join("\n") }))
    try {
      const r = await fetch("/api/assistant", { method: "POST", signal: abort.signal, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jobId, messages: [...history, { role: "user", text: question }] }) })
      if (!r.ok || !r.body) {
        const body = await r.json().catch(() => ({}))
        change(id, () => ({ error: body.message || "Something went wrong. Please try again." }))
        return
      }
      const reader = r.body.pipeThrough(new TextDecoderStream()).getReader()
      for (let rest = ""; ; ) {
        const { done, value } = await reader.read()
        if (done) break
        const lines = (rest + value).split("\n")
        rest = lines.pop()!
        for (const line of lines) {
          const e = JSON.parse(line) as AssistantEvent
          if (e.type === "text") change(id, (x) => ({ text: x.text + e.text }))
          else if (e.type === "step") change(id, (x) => ({ steps: x.steps[x.steps.length - 1] === e.text ? x.steps : [...x.steps, e.text], text: x.text && !x.text.endsWith("\n\n") ? `${x.text}\n\n` : x.text }))
          else if (e.type === "proposal") change(id, (x) => ({ cards: [...x.cards, { ...e.proposal, state: "open" }] }))
          else if (e.type === "done") change(id, () => ({ how: e.level === 1 ? "Answered without AI" : `${e.level === 2 ? "AI chose what to look up" : "AI explained"} · ${e.requests} AI ${e.requests === 1 ? "request" : "requests"}` }))
          else change(id, () => ({ error: e.message }))
        }
      }
    } catch {
      change(id, () => ({ error: abort.signal.aborted ? "Stopped." : "The connection was lost. Please try again." }))
    } finally {
      stop.current = null
      setBusy(false)
    }
  }

  const quick = async (q: (typeof QUICK)[number]) => {
    if (busy) return
    const id = open(q.label)
    try {
      const r = await fetch("/api/assistant", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ quick: q.id, jobId }) })
      const body = await r.json()
      change(id, () => (r.ok ? { text: body.text } : { error: body.message }))
    } catch {
      change(id, () => ({ error: "No connection. Please try again." }))
    } finally {
      setBusy(false)
    }
  }

  const apply = async (entry: number, at: number, card: Card) => {
    const set = (patch: Partial<Card>) => change(entry, (e) => ({ cards: e.cards.map((c, i) => (i === at ? { ...c, ...patch } : c)) }))
    set({ state: "applying", result: undefined })
    try {
      const r = await fetch(card.url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(card.body) })
      const body = await r.json()
      if (!r.ok) return set({ state: "open", result: body.message })
      set({ state: "done", result: body.message || "Done", jobId: body.jobId })
      // A first move of a published timetable makes a draft: the conversation goes on with that draft
      if (body.jobId && body.jobId !== jobId) load(body.jobId)
    } catch {
      set({ state: "open", result: "No connection. Nothing was changed." })
    }
  }

  return (
    <div className="space-y-4">
      {loadError && <p role="alert" className="rounded-md border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-200">{loadError}</p>}
      <div className="flex flex-wrap items-center gap-2">
        {QUICK.map((q) => <Button key={q.id} size="sm" variant="outline" disabled={busy} onClick={() => quick(q)}>{q.label}</Button>)}
        {timetables.length > 0 && (
          <select aria-label="Timetable to work on" value={jobId ?? ""} disabled={busy} onChange={(e) => setJobId(e.target.value)} className="h-8 max-w-full rounded-md border border-slate-600 bg-slate-800 px-2 text-sm text-white sm:ml-auto sm:max-w-80">
            {timetables.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
          </select>
        )}
      </div>

      <div className="flex h-[calc(100vh-24rem)] min-h-96 flex-col rounded-lg border border-slate-700 bg-slate-800/60">
        <div className="flex-1 space-y-5 overflow-y-auto p-4" aria-live="polite">
          {entries.length === 0 && (
            <div className="mx-auto max-w-xl py-6 text-center text-slate-300">
              <MessageCircle className="mx-auto mb-3 size-8 text-blue-300" />
              <p className="mb-4">Press a question above, or write your own in any language.</p>
              <div className="flex flex-col items-center gap-2">{EXAMPLES.map((x) => <button key={x} type="button" onClick={() => setDraft(x)} className="rounded-full border border-slate-600 px-4 py-1.5 text-sm text-slate-200 hover:border-blue-400">{x}</button>)}</div>
            </div>
          )}
          {entries.map((e, n) =>
            e.role === "user" ? (
              <p key={e.id} className="ml-auto w-fit max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-sm bg-blue-600 px-4 py-2 text-white">{e.text}</p>
            ) : (
              <div key={e.id} className="max-w-[60rem] space-y-3">
                {e.steps.length > 0 && <p className="text-xs text-slate-400">{e.steps.join(" · ")}</p>}
                {e.text && <Rich text={e.text} />}
                {busy && n === entries.length - 1 && <p className="flex items-center gap-2 text-sm text-slate-400"><Loader2 className="size-4 animate-spin" />Working…</p>}
                {e.cards.map((c, i) => (
                  <div key={i} className={`rounded-lg border p-4 ${c.state === "done" ? "border-emerald-500/40 bg-emerald-500/5" : c.state === "dismissed" ? "border-slate-700 opacity-60" : "border-blue-500/50 bg-blue-500/10"}`}>
                    <p className="font-semibold text-white">{c.title}</p>
                    <ul className="mt-1 space-y-0.5 text-sm text-slate-200">{c.details.map((d) => <li key={d}>{d}</li>)}</ul>
                    {c.result && <p role="status" className={`mt-2 text-sm ${c.state === "done" ? "text-emerald-300" : "text-amber-200"}`}>{c.result}</p>}
                    {(c.state === "open" || c.state === "applying") && (
                      <div className="mt-3 flex gap-2">
                        <Button size="sm" disabled={c.state === "applying"} onClick={() => apply(e.id, i, c)}>{c.state === "applying" ? <Loader2 className="animate-spin" /> : <Check />}Apply</Button>
                        <Button size="sm" variant="ghost" disabled={c.state === "applying"} onClick={() => change(e.id, (x) => ({ cards: x.cards.map((y, j) => (j === i ? { ...y, state: "dismissed" } : y)) }))}><X />No</Button>
                      </div>
                    )}
                    {c.state === "done" && c.jobId && <Link href={`/department/editor?job=${c.jobId}`} className="mt-2 inline-block text-sm text-blue-300 underline underline-offset-2">See it in the editor</Link>}
                  </div>
                ))}
                {e.error && <p role="alert" className="text-sm text-amber-200">{e.error}</p>}
                {e.how && !e.error && <p className="text-xs text-slate-500">{e.how}</p>}
              </div>
            ),
          )}
          <div ref={end} />
        </div>
        <form onSubmit={(e) => { e.preventDefault(); ask(draft) }} className="flex items-end gap-2 border-t border-slate-700 p-3">
          <textarea aria-label="Your question" value={draft} rows={1} maxLength={4000} placeholder="Ask, or say what should change" onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); ask(draft) } }}
            className="max-h-40 min-h-10 flex-1 resize-none rounded-md border border-slate-600 bg-slate-900 px-3 py-2 text-white [field-sizing:content]" />
          {busy && stop.current ? <Button type="button" variant="outline" onClick={() => stop.current?.abort()}><Square />Stop</Button> : <Button type="submit" disabled={busy || !draft.trim()}><Send />Ask</Button>}
          {entries.length > 0 && !busy && <Button type="button" variant="ghost" size="icon" aria-label="New conversation" onClick={() => setEntries([])}><RotateCcw /></Button>}
        </form>
      </div>
      <p className="text-xs text-slate-400">Common questions are answered by the app itself, without AI. Other questions go to an open AI model (gpt-oss) running at Groq, which picks what to look up; the facts come from the app. It receives your question and the names of teachers, classes, subjects and rooms it looks up. Emails, phone numbers and reasons for leave are never sent. It can make mistakes; every change is checked again when you press Apply.</p>
    </div>
  )
}

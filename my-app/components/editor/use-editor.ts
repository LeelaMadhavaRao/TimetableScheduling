"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Board, describeChanges, type EditorProblem, type EditorSlot, type Target } from "@/lib/timetable-editor"

// State of the timetable editor: undo/redo history and automatic saving.

export interface Snapshot {
  slots: EditorSlot[]
  /** Teacher per course where it was changed here */
  teachers: Record<string, string>
}

export interface Loaded {
  problem: EditorProblem
  slots: EditorSlot[]
  dropped: number
  jobId: string
  rev: number
  isPublished: boolean
  isEditedCopy: boolean
}

export type SaveState = { kind: "saved" | "saving" | "waiting" } | { kind: "error" | "conflict"; message: string }

const SAVE_DELAY_MS = 900
const MAX_HISTORY = 200
let counter = 0
export const newSlotId = () => `new-${Date.now().toString(36)}-${counter++}`

/** Keeps the ids of classes the solver left alone, so history and "what changed" stay readable */
function relabel(before: EditorSlot[], after: EditorSlot[]): EditorSlot[] {
  // Sessions of one lab are alike; those of a linked class are told apart by their course key
  const place = (s: EditorSlot) => `${s.course}@${s.day}-${s.start}`
  const spare = new Map<string, EditorSlot[]>()
  const exact = new Map(before.map((s) => [place(s), s]))
  const matched = new Set(after.flatMap((s) => exact.get(place(s))?.id ?? []))
  for (const s of before) if (!matched.has(s.id)) spare.set(s.course, [...(spare.get(s.course) || []), s])
  return after.map((s) => ({ ...s, id: exact.get(place(s))?.id ?? spare.get(s.course)?.shift()?.id ?? newSlotId() }))
}

export function useEditor(loaded: Loaded) {
  const [history, setHistory] = useState<{ past: Snapshot[]; now: Snapshot; future: Snapshot[] }>({
    past: [],
    now: { slots: loaded.slots, teachers: {} },
    future: [],
  })
  const [jobId, setJobId] = useState(loaded.jobId)
  const [isPublished, setIsPublished] = useState(loaded.isPublished)
  const [saveState, setSaveState] = useState<SaveState>({ kind: "saved" })
  const { now } = history

  // Teachers already changed in an earlier session arrive as the course's own teacher
  const baseTeachers = useMemo(() => Object.fromEntries(loaded.problem.courses.map((c) => [c.key, c.facultyId])), [loaded.problem])
  const problem = useMemo<EditorProblem>(
    () => ({ ...loaded.problem, courses: loaded.problem.courses.map((c) => (now.teachers[c.key] ? { ...c, facultyId: now.teachers[c.key] } : c)) }),
    [loaded.problem, now.teachers],
  )
  const board = useMemo(() => new Board(problem, now.slots), [problem, now.slots])
  const changes = useMemo(() => describeChanges(loaded.slots, now.slots, board), [loaded.slots, now.slots, board])

  const commit = useCallback((next: Partial<Snapshot>) => {
    setHistory((h) => ({ past: [...h.past, h.now].slice(-MAX_HISTORY), now: { ...h.now, ...next }, future: [] }))
  }, [])
  const undo = useCallback(() => {
    setHistory((h) => (h.past.length === 0 ? h : { past: h.past.slice(0, -1), now: h.past[h.past.length - 1], future: [h.now, ...h.future] }))
  }, [])
  const redo = useCallback(() => {
    setHistory((h) => (h.future.length === 0 ? h : { past: [...h.past, h.now], now: h.future[0], future: h.future.slice(1) }))
  }, [])

  // --- saving ----------------------------------------------------------------

  const latest = useRef(now)
  const saved = useRef(now)
  const server = useRef({ jobId: loaded.jobId, rev: loaded.rev })
  const inFlight = useRef<Promise<boolean> | null>(null)
  latest.current = now

  /** Saves until nothing is left to save; resolves to false if the last attempt failed */
  const flush = useCallback((): Promise<boolean> => {
    if (inFlight.current) return inFlight.current
    const run = async () => {
      while (saved.current !== latest.current) {
        const snapshot = latest.current
        setSaveState({ kind: "saving" })
        try {
          const response = await fetch("/api/timetable/editor", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "save", ...server.current, slots: snapshot.slots, teachers: { ...baseTeachers, ...snapshot.teachers } }),
          })
          const result = await response.json()
          if (!response.ok) {
            setSaveState({ kind: result.conflict ? "conflict" : "error", message: result.message || "Saving failed" })
            return false
          }
          saved.current = snapshot
          if (result.jobId !== server.current.jobId) {
            // The first edit of a generated or published timetable continues in its own copy
            window.history.replaceState(null, "", `/department/editor?job=${result.jobId}`)
            setJobId(result.jobId)
            setIsPublished(false)
          }
          server.current = { jobId: result.jobId, rev: result.rev }
        } catch {
          setSaveState({ kind: "error", message: "No connection. Your changes are still on this page." })
          return false
        }
      }
      setSaveState({ kind: "saved" })
      return true
    }
    inFlight.current = run().finally(() => {
      inFlight.current = null
    })
    return inFlight.current
  }, [baseTeachers])

  useEffect(() => {
    if (saved.current === now) return
    setSaveState((s) => (s.kind === "conflict" ? s : { kind: "waiting" }))
    const timer = setTimeout(flush, SAVE_DELAY_MS)
    return () => clearTimeout(timer)
  }, [now, flush])

  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (saved.current !== latest.current) e.preventDefault()
    }
    window.addEventListener("beforeunload", warn)
    return () => window.removeEventListener("beforeunload", warn)
  }, [])

  // --- edits -------------------------------------------------------------------

  const applyTarget = useCallback(
    (t: Target) => {
      const changed = new Map(t.slots.map((s) => [s.id, s]))
      const kept = now.slots.map((s) => changed.get(s.id) ?? s)
      const known = new Set(now.slots.map((s) => s.id))
      commit({ slots: [...kept, ...t.slots.filter((s) => !known.has(s.id))] })
    },
    [commit, now.slots],
  )
  const patch = useCallback((id: string, change: Partial<EditorSlot>) => commit({ slots: now.slots.map((s) => (s.id === id ? { ...s, ...change } : s)) }), [commit, now.slots])
  const unplace = useCallback((id: string) => commit({ slots: now.slots.filter((s) => s.id !== id) }), [commit, now.slots])
  const setTeacher = useCallback(
    (course: string, facultyId: string, clashing: string[]) => {
      const off = new Set(clashing)
      commit({
        teachers: { ...now.teachers, [course]: facultyId },
        slots: now.slots.filter((s) => !off.has(s.id)).map((s) => (s.course === course ? { ...s, facultyId } : s)),
      })
    },
    [commit, now],
  )
  const lockWhere = useCallback((test: (s: EditorSlot) => boolean, locked: boolean) => commit({ slots: now.slots.map((s) => (test(s) ? { ...s, locked } : s)) }), [commit, now.slots])

  /** Places every missing class; returns a sentence for the user */
  const placeAll = useCallback(async (): Promise<string> => {
    const simple = new Board(problem, now.slots)
    const total = simple.missing().reduce((n, m) => n + m.length * m.count, 0)
    const first = simple.placeMissing(newSlotId, false)
    if (first.left === 0) {
      commit({ slots: [...simple.slots.values()] })
      return `Placed ${total} period${total === 1 ? "" : "s"}. Nothing else moved.`
    }
    try {
      const response = await fetch("/api/timetable/editor", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "complete", jobId: server.current.jobId, slots: now.slots, teachers: { ...baseTeachers, ...now.teachers } }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.message)
      commit({ slots: relabel(now.slots, result.slots) })
      const lost = result.periodsLost as number
      const moved = `${result.periodsMoved} other period${result.periodsMoved === 1 ? "" : "s"} moved${result.provenMinimal ? ", the fewest possible" : ""}.`
      return lost === 0 ? `Everything is placed. ${moved}` : `${lost} period${lost === 1 ? "" : "s"} cannot be placed${result.provenMinimal ? " with the current rules and locks" : ""}. ${moved}`
    } catch {
      // The solver may be asleep or not deployed: the built-in method still helps, without a proof
      const own = new Board(problem, now.slots)
      const r = own.placeMissing(newSlotId, true)
      if (r.placed > 0) commit({ slots: [...own.slots.values()] })
      return `The solver was not reachable, so the quick method was used: ${r.placed} period${r.placed === 1 ? "" : "s"} placed, ${r.moved} class${r.moved === 1 ? "" : "es"} moved${r.left > 0 ? `, ${r.left} still to place` : ""}.`
    }
  }, [problem, now, commit, baseTeachers])

  return {
    board, problem, slots: now.slots, jobId, isPublished, setIsPublished, changes, saveState, flush, undo, redo,
    canUndo: history.past.length > 0, canRedo: history.future.length > 0, applyTarget, patch, unplace, setTeacher, lockWhere, placeAll,
  }
}

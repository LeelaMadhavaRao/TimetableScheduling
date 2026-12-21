"use client"

import Link from "next/link"
import { Fragment, useCallback, useEffect, useMemo, useState } from "react"
import { AlertTriangle, ArrowLeftRight, Check, ChevronLeft, ChevronRight, CloudOff, Loader2, Lock, LockOpen, Redo2, Sparkles, Star, Undo2, Upload, Wand2, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { placeLabel, roomsOf, sectionsOf, teachersOf, type EditorCourse, type EditorSlot, type MissingClass, type Target } from "@/lib/timetable-editor"
import { weekDays, weekPeriods } from "@/lib/week-view"
import { newSlotId, useEditor, type Loaded } from "./use-editor"

type View = "class" | "teacher" | "room" | "day"
const VIEWS: { id: View; label: string }[] = [
  { id: "class", label: "Class" },
  { id: "teacher", label: "Teacher" },
  { id: "room", label: "Room" },
  { id: "day", label: "Whole day" },
]

const HUES = [
  "bg-sky-500/20 border-sky-400/60", "bg-violet-500/20 border-violet-400/60", "bg-teal-500/20 border-teal-400/60", "bg-pink-500/20 border-pink-400/60",
  "bg-indigo-500/20 border-indigo-400/60", "bg-cyan-500/20 border-cyan-400/60", "bg-fuchsia-500/20 border-fuchsia-400/60", "bg-blue-500/20 border-blue-400/60",
]
const hue = (text: string) => HUES[[...text].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % HUES.length]

const TARGET_STYLE: Record<Target["kind"], string> = {
  here: "",
  free: "bg-emerald-500/15 outline-2 -outline-offset-2 outline-dashed outline-emerald-400/70",
  swap: "bg-amber-500/15 outline-2 -outline-offset-2 outline-dashed outline-amber-400/70",
  shift: "bg-amber-500/10 outline-2 -outline-offset-2 outline-dotted outline-amber-400/60",
  blocked: "bg-slate-950/50",
}
const KIND_ORDER: Target["kind"][] = ["free", "swap", "shift", "blocked", "here"]
const usable = (t?: Target) => !!t && (t.kind === "free" || t.kind === "swap" || t.kind === "shift")

export function TimetableEditor({ loaded }: { loaded: Loaded }) {
  const ed = useEditor(loaded)
  const { board, problem, slots } = ed
  const DAYS = useMemo(() => weekDays(board.week), [board.week])
  const columns = useMemo(() => weekPeriods(board.week), [board.week])

  const [view, setView] = useState<View>("class")
  const [chosen, setChosen] = useState<Record<View, string>>({ class: "", teacher: "", room: "", day: "0" })
  /** Selected class: already in the grid, or a new one from the tray */
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [fromTray, setFromTray] = useState<EditorSlot | null>(null)
  const [hover, setHover] = useState<{ day: number; period: number } | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [placing, setPlacing] = useState(false)
  const [publishOpen, setPublishOpen] = useState(false)

  const selected = fromTray ?? (selectedId ? (board.slots.get(selectedId) ?? null) : null)
  const selectedCourse = selected ? board.courses.get(selected.course) : undefined
  const targets = useMemo(() => (selected ? board.targets(selected) : null), [board, selected])
  const missing = useMemo(() => board.missing(), [board])
  const problems = useMemo(() => board.problems(), [board])
  const idle = useMemo(() => board.idlePeriods(), [board])
  const missingPeriods = missing.reduce((n, m) => n + m.length * m.count, 0)
  const bestStarts = useMemo(() => {
    if (!targets) return []
    return [...targets.values()].filter(usable).sort((a, b) => a.penalty - b.penalty)
  }, [targets])

  const clear = useCallback(() => {
    setSelectedId(null)
    setFromTray(null)
    setHover(null)
  }, [])
  const select = (id: string) => {
    setMessage(null)
    setFromTray(null)
    setHover(null)
    setSelectedId((old) => (old === id ? null : id))
  }
  const pickMissing = (m: MissingClass) => {
    const c = board.courses.get(m.course)!
    setMessage(null)
    setSelectedId(null)
    setHover(null)
    setFromTray((old) => (old?.course === m.course && old.length === m.length ? null : { id: newSlotId(), course: m.course, facultyId: c.facultyId, roomId: "", day: -1, start: 0, length: m.length }))
    // Show the class being placed, so the free cells are in view
    if (view === "class") setChosen((x) => ({ ...x, class: sectionsOf(c).includes(x.class) ? x.class : c.sectionId }))
  }

  /** A lab covers several periods: whichever of them is pointed at, use the best start that covers it */
  const targetAt = useCallback(
    (day: number, period: number): Target | undefined => {
      if (!targets || !selected) return undefined
      const starts = Array.from({ length: selected.length }, (_, i) => period - i).filter((p) => p >= 1)
      const options = starts.map((p) => targets.get(`${day}-${p}`)!).filter((t) => t)
      return options.sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || Math.abs(a.start - period) - Math.abs(b.start - period))[0]
    },
    [targets, selected],
  )

  const place = (t: Target | undefined) => {
    if (!t || !selected) return
    if (!usable(t)) {
      if (t.kind === "blocked") setMessage(`${placeLabel(t.day, t.start, selected.length)} is not possible: ${t.notes.join(". ")}`)
      return
    }
    ed.applyTarget(t)
    const what = `${selectedCourse?.subjectCode} (${selectedCourse?.sectionName})`
    setMessage(`${what} is now at ${placeLabel(t.day, t.start, selected.length)}. ${t.kind === "free" ? "" : t.notes.join(". ")}`)
    setSelectedId(selected.id)
    setFromTray(null)
    setHover(null)
  }

  const takeOff = useCallback(
    (s: EditorSlot) => {
      if (s.locked) return setMessage("This class is locked. Unlock it first.")
      ed.unplace(s.id)
      clear()
      setMessage("Moved to the list of classes to place")
    },
    [ed, clear],
  )

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement
      if (el.closest("input, select, textarea, [role=dialog]")) return
      const mod = e.ctrlKey || e.metaKey
      const key = e.key.toLowerCase()
      if (mod && key === "z") {
        e.preventDefault()
        if (e.shiftKey) ed.redo()
        else ed.undo()
      } else if (mod && key === "y") {
        e.preventDefault()
        ed.redo()
      } else if (e.key === "Escape") clear()
      else if (!mod && selected && !fromTray && key === "l") ed.patch(selected.id, { locked: !selected.locked })
      else if (!mod && selected && !fromTray && (e.key === "Delete" || e.key === "Backspace")) takeOff(selected)
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [ed, selected, fromTray, clear, takeOff])

  const placeAll = async () => {
    setPlacing(true)
    clear()
    try {
      setMessage(await ed.placeAll())
    } finally {
      setPlacing(false)
    }
  }

  // --- what the grid shows -----------------------------------------------------

  const options = useMemo(() => {
    const section = new Map<string, string>()
    for (const c of problem.courses) sectionsOf(c).forEach((id, i, all) => section.set(id, all.length > 1 ? (c.sectionName.split(" + ")[i] ?? c.sectionName) : c.sectionName))
    const teaching = new Set([...problem.courses.flatMap((c) => c.link?.parts.map((p) => p.facultyId) ?? [c.facultyId]), ...slots.map((s) => s.facultyId)])
    const rooms = new Set(slots.flatMap(roomsOf))
    return {
      class: [...section].map(([id, label]) => ({ id, label })),
      teacher: problem.faculty.filter((f) => teaching.has(f.id)).map((f) => ({ id: f.id, label: `${f.name} (${f.code})` })).sort((a, b) => a.label.localeCompare(b.label)),
      room: problem.rooms.filter((r) => rooms.has(r.id)).map((r) => ({ id: r.id, label: r.name })).sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true })),
      day: DAYS.map((d, i) => ({ id: String(i), label: d })),
    }
  }, [problem, slots, DAYS])
  const list = options[view]
  const current = list.find((o) => o.id === chosen[view]) ?? list[0]
  const step = (by: number) => {
    const i = list.findIndex((o) => o.id === current?.id)
    setChosen((x) => ({ ...x, [view]: list[(i + by + list.length) % list.length].id }))
  }

  const rows = useMemo(() => {
    if (view === "day") return options.class.map((c) => ({ key: c.id, label: c.label, day: Number(current?.id ?? 0), section: c.id as string | null }))
    return DAYS.map((d, i) => ({ key: d, label: d, day: i, section: null as string | null }))
  }, [view, options.class, current?.id, DAYS])

  const inRow = useMemo(() => {
    const out = new Map<string, EditorSlot[]>()
    for (const s of slots) {
      const c = board.courses.get(s.course)
      const sections = c ? sectionsOf(c) : []
      const id = current?.id ?? ""
      const match = view === "class" ? sections.includes(id) : view === "teacher" ? teachersOf(s, c).includes(id) : view === "room" ? roomsOf(s).includes(id) : String(s.day) === id
      if (!match) continue
      for (const key of view === "day" ? sections : [DAYS[s.day]]) out.set(key, [...(out.get(key) || []), s])
    }
    return out
  }, [slots, view, current?.id, board, DAYS])

  const busyNote = (day: number, p: number): string | undefined => {
    if (view === "teacher") return problem.busyFaculty[current?.id ?? ""]?.[`${day}-${p}`]
    if (view === "room") return problem.busyRooms[current?.id ?? ""]?.[`${day}-${p}`]
  }
  const away = (day: number, p: number) => {
    const keys = view === "teacher" ? problem.availability[current?.id ?? ""] : undefined
    return !!keys && !keys.includes(`${day}-${p}`)
  }

  const card = (s: EditorSlot, t: Target | undefined) => {
    const c = board.courses.get(s.course)!
    const active = s.id === selectedId
    const broken = problems.some((x) => x.slotId === s.id)
    // Linked class: only the parts that concern the teacher or room on screen
    const parts = (c.link?.parts ?? [])
      .map((p, i) => ({ name: c.partNames?.[i] ?? "", facultyId: p.facultyId, roomId: roomsOf(s)[i] }))
      .filter((p) => (view === "teacher" ? p.facultyId === current?.id : view === "room" ? p.roomId === current?.id : true))
    return (
      <div
        key={s.id}
        role="button"
        tabIndex={0}
        aria-pressed={active}
        aria-label={`${c.subjectName}, ${c.sectionName}, ${teachersOf(s, c).map(board.teacherName).join(", ")}, ${roomsOf(s).map(board.roomName).join(", ")}, ${placeLabel(s.day, s.start, s.length)}${s.locked ? ", locked" : ""}`}
        draggable={!s.locked}
        onDragStart={(e) => {
          e.dataTransfer.effectAllowed = "move"
          e.dataTransfer.setData("text/plain", s.id)
          // Changing the page inside dragstart cancels the drag in Chrome
          setTimeout(() => {
            setMessage(null)
            setFromTray(null)
            setSelectedId(s.id)
          })
        }}
        onDragEnd={() => setHover(null)}
        onClick={() => select(s.id)}
        onKeyDown={(e) => {
          if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
            e.preventDefault()
            select(s.id)
          }
        }}
        className={`relative h-full rounded-md border px-2 py-1.5 text-left outline-offset-2 ${s.locked ? "cursor-pointer" : "cursor-grab active:cursor-grabbing"} ${hue(c.subjectCode)} ${active ? "ring-2 ring-white" : ""} ${broken ? "ring-2 ring-red-500" : ""} ${selected && !active && !usable(t) ? "opacity-45" : ""}`}
      >
        <div className="flex items-start justify-between gap-1">
          <span className="text-sm font-semibold text-white leading-tight">{c.link ? c.link.name : c.subjectCode}</span>
          <span className="flex shrink-0 gap-0.5 pt-0.5">
            {broken && <AlertTriangle className="size-3.5 text-red-400" aria-label="Breaks a rule" />}
            {s.locked && <Lock className="size-3.5 text-amber-300" aria-label="Locked" />}
          </span>
        </div>
        {view !== "class" && view !== "day" && <div className="text-xs text-slate-100 truncate">{c.sectionName}</div>}
        {parts.map((p, i) => (
          <div key={i} className="text-xs text-slate-200 truncate" title={`${p.name}: ${board.teacherName(p.facultyId)}, ${board.roomName(p.roomId)}`}>
            {[p.name, view === "teacher" ? "" : board.teacherName(p.facultyId), view === "room" ? "" : board.roomName(p.roomId)].filter(Boolean).join(" · ")}
          </div>
        ))}
        {!c.link && view !== "teacher" && <div className="text-xs text-slate-200 truncate">{board.teacherName(s.facultyId)}</div>}
        {!c.link && view !== "room" && <div className="text-xs text-slate-300 truncate">{board.roomName(s.roomId)}</div>}
        {usable(t) && !active && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              place(t)
            }}
            className="mt-1 inline-flex items-center gap-1 whitespace-nowrap rounded bg-amber-500 px-1.5 py-0.5 text-xs font-semibold text-slate-950 hover:bg-amber-400"
          >
            {t!.kind === "swap" && <ArrowLeftRight className="size-3" />}
            {t!.kind === "swap" ? "Swap" : "Make room"}
          </button>
        )}
      </div>
    )
  }

  const hovered = hover && targetAt(hover.day, hover.period)
  const hint = hovered
    ? hovered.kind === "blocked"
      ? { tone: "text-red-300", text: `${placeLabel(hovered.day, hovered.start, selected?.length)}: ${hovered.notes.join(". ")}` }
      : { tone: hovered.kind === "free" ? "text-emerald-300" : "text-amber-300", text: `${placeLabel(hovered.day, hovered.start, selected?.length)}: ${hovered.notes.join(". ")}` }
    : selected && !message
      ? { tone: "text-slate-200", text: "Green cells are free. Amber cells swap or make room. Point at any other cell to see why it is blocked." }
      : { tone: "text-slate-300", text: message ?? "Drag a class to move it, or click it and then click a green cell." }

  const ofSelected = (section: string | null) => !section || (!!selectedCourse && sectionsOf(selectedCourse).includes(section))
  const cellProps = (day: number, period: number, section: string | null) => {
    if (!selected || !ofSelected(section)) return {}
    const t = targetAt(day, period)
    return {
      onDragOver: (e: React.DragEvent) => {
        if (usable(t)) e.preventDefault()
        if (hover?.day !== day || hover?.period !== period) setHover({ day, period })
      },
      onDrop: (e: React.DragEvent) => {
        e.preventDefault()
        place(t)
      },
      onMouseEnter: () => setHover({ day, period }),
      onMouseLeave: () => setHover(null),
    }
  }

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-2">
        <div role="group" aria-label="Show timetable by" className="flex rounded-lg border border-slate-600 bg-slate-800 p-0.5">
          {VIEWS.map((v) => (
            <button
              key={v.id}
              type="button"
              aria-pressed={view === v.id}
              onClick={() => setView(v.id)}
              className={`rounded-md px-3 py-1.5 text-sm ${view === v.id ? "bg-blue-600 text-white" : "text-slate-300 hover:text-white"}`}
            >
              {v.label}
            </button>
          ))}
        </div>
        <div className="flex items-center">
          <Button variant="ghost" size="icon-sm" aria-label="Previous" onClick={() => step(-1)}><ChevronLeft /></Button>
          <select
            aria-label={`Choose ${view}`}
            value={current?.id ?? ""}
            onChange={(e) => setChosen((x) => ({ ...x, [view]: e.target.value }))}
            className="h-9 max-w-56 rounded-md border border-slate-600 bg-slate-800 px-2 text-sm text-white"
          >
            {list.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
          </select>
          <Button variant="ghost" size="icon-sm" aria-label="Next" onClick={() => step(1)}><ChevronRight /></Button>
        </div>
        <div className="flex items-center gap-1 sm:ml-auto">
          <SaveIndicator state={ed.saveState} retry={ed.flush} published={ed.isPublished} />
          <Button variant="outline" size="sm" onClick={ed.undo} disabled={!ed.canUndo} title="Undo (Ctrl+Z)"><Undo2 />Undo</Button>
          <Button variant="outline" size="sm" onClick={ed.redo} disabled={!ed.canRedo} title="Redo (Ctrl+Y)"><Redo2 />Redo</Button>
          <Button size="sm" className="bg-emerald-600 hover:bg-emerald-500 text-white" onClick={() => setPublishOpen(true)} disabled={ed.isPublished}>
            <Upload />{ed.isPublished ? "Published" : "Publish"}
          </Button>
        </div>
      </div>

      <p aria-live="polite" className={`min-h-10 rounded-md border border-slate-700 bg-slate-900/60 px-3 py-2 text-sm ${hint.tone}`}>{hint.text}</p>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
        {/* Grid */}
        <div className="overflow-x-auto rounded-lg border border-slate-700 bg-slate-900/60 self-start">
          <table className="w-full min-w-[52rem] table-fixed border-collapse">
            <thead>
              <tr>
                <th scope="col" className="w-20 border-b border-slate-700 p-2 text-left text-xs font-medium text-slate-400">{view === "day" ? "Class" : "Day"}</th>
                {columns.map((t) => (
                  <Fragment key={t.period}>
                    {t.breakBefore && <th aria-label={t.breakBefore} title={t.breakBefore} className="w-3 border-b border-slate-700 bg-slate-800/60" />}
                    <th scope="col" className="border-b border-slate-700 p-2 text-center">
                      <div className="text-sm font-semibold text-white">P{t.period}</div>
                      <div className="text-xs font-normal text-slate-400">{t.start}–{t.end}</div>
                    </th>
                  </Fragment>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const here = inRow.get(row.key) || []
                const cells: React.ReactNode[] = []
                for (let p = 1; p <= columns.length; ) {
                  if (columns[p - 1].breakBefore) cells.push(<td key={`break-${p}`} className="border-b border-slate-700 bg-slate-800/60" />)
                  const starting = here.filter((s) => s.start === p)
                  const span = Math.max(1, ...starting.map((s) => s.length))
                  const inside = here.filter((s) => s.start >= p && s.start < p + span)
                  // A class may run through a short tea break; its cell then covers that column too
                  const breaks = columns.slice(p, p + span - 1).filter((c) => c.breakBefore).length
                  const relevant = !!selected && ofSelected(row.section)
                  const t = relevant ? targetAt(row.day, p) : undefined
                  const star = relevant && bestStarts.slice(0, 3).some((b) => b.kind === "free" && b.day === row.day && p >= b.start && p < b.start + selected!.length)
                  const isHover = hover?.day === row.day && hover.period === p && relevant
                  const busy = busyNote(row.day, p)
                  const props = cellProps(row.day, p, row.section)
                  cells.push(
                    <td
                      key={p}
                      colSpan={span + breaks}
                      {...props}
                      className={`h-[4.5rem] border-b border-l border-slate-700/70 p-1 align-top transition-colors ${t ? TARGET_STYLE[t.kind] : selected && row.section ? "opacity-40" : ""} ${isHover ? "brightness-150" : ""}`}
                    >
                      {inside.length > 0 ? (
                        <div className="flex h-full flex-col gap-1">{inside.map((s) => card(s, t))}</div>
                      ) : busy ? (
                        <div className="flex h-full items-center justify-center rounded-md bg-slate-800 px-1 text-center text-xs text-slate-400">{busy} (other timetable)</div>
                      ) : usable(t) ? (
                        <button
                          type="button"
                          onClick={() => place(t)}
                          onFocus={() => setHover({ day: row.day, period: p })}
                          aria-label={`Place at ${placeLabel(t!.day, t!.start, selected!.length)}: ${t!.notes.join(". ")}`}
                          className="flex h-full min-h-14 w-full items-center justify-center rounded-md text-xs text-emerald-300 hover:bg-emerald-500/20"
                        >
                          {star ? <span className="inline-flex items-center gap-1 font-semibold"><Star className="size-3.5 fill-current" />Best</span> : t!.kind === "free" ? <Check className="size-4" /> : <ArrowLeftRight className="size-4 text-amber-300" />}
                        </button>
                      ) : t?.kind === "blocked" ? (
                        <button type="button" onClick={() => place(t)} aria-label={`${placeLabel(row.day, p)} blocked: ${t.notes.join(". ")}`} tabIndex={-1} className="flex h-full min-h-14 w-full items-center justify-center text-slate-600">
                          <X className="size-3.5" />
                        </button>
                      ) : away(row.day, p) ? (
                        <div className="flex h-full min-h-14 items-center justify-center text-xs text-slate-500">Not available</div>
                      ) : null}
                    </td>,
                  )
                  p += span
                }
                return (
                  <tr key={row.key}>
                    <th scope="row" className="border-b border-slate-700 p-2 text-left text-sm font-medium text-white">{view === "day" ? row.label : row.label.slice(0, 3)}</th>
                    {cells}
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>

        {/* Side panel; on phones it slides up over the page while a class is selected */}
        <aside className="space-y-4">
          {selected && selectedCourse && (
            <section
              aria-label="Selected class"
              className="max-lg:fixed max-lg:inset-x-0 max-lg:bottom-0 max-lg:m-0! max-lg:z-40 max-lg:max-h-[45vh] max-lg:overflow-y-auto max-lg:rounded-t-xl rounded-lg border border-blue-500/50 bg-slate-800 p-4 space-y-4 shadow-xl"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h2 className="font-semibold text-white">{selectedCourse.subjectName}</h2>
                  <p className="text-sm text-slate-300">{selectedCourse.sectionName} · {fromTray ? "not placed yet" : placeLabel(selected.day, selected.start, selected.length)}</p>
                </div>
                <Button variant="ghost" size="icon-sm" aria-label="Close" onClick={clear}><X /></Button>
              </div>

              <div>
                <h3 className="mb-1.5 text-sm font-medium text-slate-200">Best places</h3>
                {selected.locked ? (
                  <p className="text-sm text-slate-400">Unlock this class to move it.</p>
                ) : bestStarts.length === 0 ? (
                  <p className="text-sm text-amber-200">No place works with the current rules. Try another teacher, or unlock a class.</p>
                ) : (
                  <ul className="space-y-1.5">
                    {bestStarts.slice(0, 4).map((t) => (
                      <li key={`${t.day}-${t.start}`}>
                        <button
                          type="button"
                          onClick={() => place(t)}
                          onMouseEnter={() => setHover({ day: t.day, period: t.start })}
                          onMouseLeave={() => setHover(null)}
                          className="w-full rounded-md border border-slate-600 bg-slate-900/60 px-3 py-2 text-left hover:border-emerald-400"
                        >
                          <span className="text-sm font-semibold text-white">{placeLabel(t.day, t.start, selected.length)}</span>
                          <span className="block text-xs text-slate-300">{t.notes.join(" · ")}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {selectedCourse.link ? <p className="text-sm text-slate-400">These classes move together. Change their teachers under Groups.</p> : <TeacherPicker course={selectedCourse} ed={ed} onChange={(text) => { clear(); setMessage(text) }} />}

              {!fromTray && (
                <>
                  {roomsOf(selected).map((roomId, part) => <label key={part} className="block text-sm font-medium text-slate-200">
                    Room{selectedCourse.partNames ? ` for ${selectedCourse.partNames[part]}` : ""}
                    <select
                      value={roomId}
                      onChange={(e) => {
                        const rooms = roomsOf(selected).map((r, i) => (i === part ? e.target.value : r))
                        ed.patch(selected.id, selectedCourse.link ? { rooms, roomId: rooms[0] } : { roomId: rooms[0] })
                      }}
                      className="mt-1 h-9 w-full rounded-md border border-slate-600 bg-slate-900 px-2 text-sm font-normal text-white">
                      {board.roomOptions(selected, part).map((r) => (
                        <option key={r.id} value={r.id} disabled={!!r.blocker && r.id !== roomId}>{r.name} · {r.capacity} seats{r.blocker ? ` · ${r.blocker}` : ""}</option>
                      ))}
                    </select>
                  </label>)}
                  <div className="flex gap-2">
                    <Button variant="outline" size="sm" onClick={() => ed.patch(selected.id, { locked: !selected.locked })} title="L">
                      {selected.locked ? <LockOpen /> : <Lock />}{selected.locked ? "Unlock" : "Lock here"}
                    </Button>
                    <Button variant="outline" size="sm" onClick={() => takeOff(selected)} disabled={selected.locked} title="Delete">Take off</Button>
                  </div>
                </>
              )}
            </section>
          )}

          <section className="rounded-lg border border-slate-700 bg-slate-800/60 p-4">
            <div className="mb-2 flex items-center justify-between gap-2">
              <h2 className="font-semibold text-white">To place{missingPeriods > 0 ? ` (${missingPeriods})` : ""}</h2>
              {missingPeriods > 0 && (
                <Button size="sm" onClick={placeAll} disabled={placing}>{placing ? <Loader2 className="animate-spin" /> : <Wand2 />}{placing ? "Placing…" : "Place all"}</Button>
              )}
            </div>
            {missing.length === 0 ? (
              <p className="text-sm text-slate-400">Every class has a time.</p>
            ) : (
              <ul className="max-h-72 space-y-1.5 overflow-y-auto">
                {missing.map((m) => {
                  const c = board.courses.get(m.course)!
                  const active = fromTray?.course === m.course && fromTray.length === m.length
                  return (
                    <li key={`${m.course}-${m.length}`}>
                      <button
                        type="button"
                        aria-pressed={active}
                        draggable
                        onDragStart={(e) => {
                          e.dataTransfer.effectAllowed = "move"
                          e.dataTransfer.setData("text/plain", m.course)
                          if (!active) setTimeout(() => pickMissing(m))
                        }}
                        onClick={() => pickMissing(m)}
                        className={`w-full cursor-grab rounded-md border px-3 py-2 text-left ${hue(c.subjectCode)} ${active ? "ring-2 ring-white" : ""}`}
                      >
                        <span className="text-sm font-semibold text-white">{c.link ? c.link.name : c.subjectCode} · {c.sectionName}</span>
                        <span className="block text-xs text-slate-200">{m.length > 1 || c.link ? `${m.count > 1 ? `${m.count} × ` : ""}${m.length}-period ${c.link ? "session" : "lab"}` : `${m.count} period${m.count === 1 ? "" : "s"}`} · {c.link ? c.subjectCode : board.teacherName(c.facultyId)}</span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}
          </section>

          <section className="rounded-lg border border-slate-700 bg-slate-800/60 p-4 text-sm">
            <h2 className="mb-2 font-semibold text-white">Check</h2>
            {problems.length === 0 ? (
              <p className="flex items-center gap-2 text-emerald-300"><Check className="size-4" />No rule is broken</p>
            ) : (
              <ul className="max-h-48 space-y-1 overflow-y-auto">
                {problems.map((x) => (
                  <li key={x.slotId}>
                    <button
                      type="button"
                      className="w-full text-left text-red-300 hover:underline"
                      onClick={() => {
                        const c = board.courses.get(board.slots.get(x.slotId)!.course)!
                        setView("class")
                        setChosen((v) => ({ ...v, class: c.sectionId }))
                        setFromTray(null)
                        setSelectedId(x.slotId)
                      }}
                    >
                      {board.describe(x.slotId)}: {x.texts.join(". ")}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <p className="mt-2 text-slate-300">Idle periods: {idle.classes} for classes, {idle.teachers} for teachers</p>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button variant="outline" size="sm" disabled={view === "day"} onClick={() => ed.lockWhere((s) => (inRow.get(DAYS[s.day]) || []).some((x) => x.id === s.id), true)}><Lock />Lock this view</Button>
              <Button variant="outline" size="sm" disabled={!slots.some((s) => s.locked)} onClick={() => ed.lockWhere(() => true, false)}><LockOpen />Unlock all</Button>
            </div>
          </section>

          {ed.changes.length > 0 && (
            <details className="rounded-lg border border-slate-700 bg-slate-800/60 p-4 text-sm">
              <summary className="cursor-pointer font-semibold text-white">Changes since you opened it ({ed.changes.length})</summary>
              <ul className="mt-2 max-h-60 space-y-1 overflow-y-auto text-slate-300">{ed.changes.map((c, i) => <li key={i}>{c}</li>)}</ul>
            </details>
          )}
        </aside>
      </div>

      <PublishDialog ed={ed} open={publishOpen} onOpenChange={setPublishOpen} missing={missingPeriods} broken={problems.length} onDone={setMessage} />
    </div>
  )
}

type Editor = ReturnType<typeof useEditor>

function TeacherPicker({ course, ed, onChange }: { course: EditorCourse; ed: Editor; onChange: (message: string) => void }) {
  const options = ed.board.teacherOptions(course.key)
  if (options.length < 2) return null
  return (
    <label className="block text-sm font-medium text-slate-200">
      Teacher for all {course.subjectCode} periods of {course.sectionName}
      <select
        value={course.facultyId}
        onChange={(e) => {
          const t = options.find((o) => o.id === e.target.value)!
          ed.setTeacher(course.key, t.id, t.clashes.map((c) => c.slotId))
          onChange(`${t.name} now teaches ${course.subjectCode} to ${course.sectionName}.${t.clashes.length > 0 ? ` ${t.clashes.length} class${t.clashes.length === 1 ? "" : "es"} need${t.clashes.length === 1 ? "s" : ""} a new time and moved to the list.` : ""}`)
        }}
        className="mt-1 h-9 w-full rounded-md border border-slate-600 bg-slate-900 px-2 text-sm font-normal text-white"
      >
        {options.map((t) => (
          <option key={t.id} value={t.id}>{t.name}{t.id === course.facultyId ? "" : t.clashes.length === 0 ? " · free for every class" : ` · ${t.clashes.length} clash${t.clashes.length === 1 ? "" : "es"}`}</option>
        ))}
      </select>
    </label>
  )
}

function SaveIndicator({ state, retry, published }: { state: Editor["saveState"]; retry: () => void; published: boolean }) {
  if (state.kind === "error" || state.kind === "conflict") {
    return (
      <span role="alert" className="flex items-center gap-2 text-sm text-red-300">
        <CloudOff className="size-4 shrink-0" />{state.message}
        <Button size="sm" variant="outline" onClick={state.kind === "conflict" ? () => window.location.reload() : retry}>{state.kind === "conflict" ? "Reload" : "Try again"}</Button>
      </span>
    )
  }
  return (
    <span className="mr-1 flex items-center gap-1.5 text-sm text-slate-400" aria-live="polite">
      {state.kind === "saved" ? <Check className="size-4" /> : <Loader2 className="size-4 animate-spin" />}
      {state.kind === "saved" ? (published ? "Live" : "Saved") : "Saving…"}
    </span>
  )
}

function PublishDialog({ ed, open, onOpenChange, missing, broken, onDone }: { ed: Editor; open: boolean; onOpenChange: (open: boolean) => void; missing: number; broken: number; onDone: (message: string) => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)
  const warnings = [
    missing > 0 ? `${missing} period${missing === 1 ? " has" : "s have"} no time yet.` : null,
    broken > 0 ? `${broken} class${broken === 1 ? " breaks" : "es break"} a rule.` : null,
  ].filter(Boolean)

  const publish = async () => {
    setBusy(true)
    setError(null)
    try {
      if (!(await ed.flush())) return setError("The latest changes could not be saved, so nothing was published.")
      const jobId = new URLSearchParams(window.location.search).get("job")
      const response = await fetch("/api/timetable/publish", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // The dialog already lists what is incomplete; double bookings are refused by the server
        body: JSON.stringify({ jobId, allowWarnings: true }),
      })
      const result = await response.json()
      if (!response.ok) return setError(result.message || "Publishing failed")
      ed.setIsPublished(true)
      setDone(true)
      onDone("Published. Teachers see it in their portal now. Further edits start a new draft.")
    } catch {
      setError("No connection. Nothing was published.")
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => { onOpenChange(o); if (!o) { setDone(false); setError(null) } }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{done ? "Timetable published" : "Publish this timetable?"}</DialogTitle>
          <DialogDescription>
            {done ? "Teachers see it in their portal. Share a read-only link with students, print it or export it from the timetable page." : "Teachers will see it, and these teacher and room times become unavailable to other departments. It replaces the current published timetable of these classes."}
          </DialogDescription>
        </DialogHeader>
        {!done && warnings.length > 0 && <p className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-200">{warnings.join(" ")} You can still publish.</p>}
        {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
        <DialogFooter>
          {done ? (
            <Button asChild><Link href="/timetable"><Sparkles />View, share or print</Link></Button>
          ) : (
            <>
              <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button onClick={publish} disabled={busy} className="bg-emerald-600 hover:bg-emerald-500 text-white">{busy && <Loader2 className="animate-spin" />}Publish</Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

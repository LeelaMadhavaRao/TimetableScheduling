import { closedOn, DAY_KINDS } from "@/lib/college-days"
import { loadDays } from "@/lib/college-server"
import { addDays, isIsoDate } from "@/lib/cover"
import { loadCoverDay } from "@/lib/cover-server"
import { diagnose, finishedProblem, hitsLinked } from "@/lib/assurance-server"
import { findMove, getEditableJob, getJobSlots, loadEditorProblem, lockKey, toEditorSlots, type EditorJob, type SlotRow } from "@/lib/editor-server"
import { fairnessReport } from "@/lib/fairness"
import { getServiceClient, type CurrentDepartmentAdmin } from "@/lib/server"
import { callSolver } from "@/lib/solver"
import { Board, placeLabel, roomsOf, sectionsOf, teachersOf, type EditorProblem, type EditorSlot } from "@/lib/timetable-editor"
import { periodText, startOf, endOf } from "@/lib/week-view"
import { fromSlotRows } from "@/supabase/functions/_shared/supabase-context"
import { lastPeriod, WEEK_DAYS, type Week } from "@/supabase/functions/_shared/week"

// What the assistant can look up and suggest. Every tool answers in plain sentences, so the
// buttons on the page can show the same answers without the language model.
//
// Nothing here changes data. A suggestion is a card with the exact request behind it; pressing
// "Apply" sends that request to the ordinary API, which checks every rule again.

export interface Proposal {
  title: string
  details: string[]
  url: string
  body: Record<string, unknown>
}
export interface Answer {
  text: string
  proposal?: Proposal
}

/** Thrown for anything the model (or the person) can correct */
export class ToolProblem extends Error {}

export interface WorkingOn {
  id: string
  label: string
  published: boolean
}

type Named = { id: string; name: string; code?: string }
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** The thing a person means by a name: exact name or code first, then a part of it */
export function pick<T extends Named>(list: T[], wanted: unknown, what: string): T {
  const w = String(wanted ?? "").trim().toLowerCase()
  const flat = (s: string) => s.toLowerCase().replace(/^(dr|mr|mrs|ms|prof)\.?\s+/, "").replace(/[\s\-_.]+/g, "")
  const found =
    list.filter((x) => x.name.toLowerCase() === w || x.code?.toLowerCase() === w)[0] ??
    (() => {
      const key = flat(w)
      const same = key ? list.filter((x) => flat(x.name) === key || (x.code && flat(x.code) === key)) : []
      const near = same.length > 0 ? same : key ? list.filter((x) => flat(x.name).includes(key)) : []
      if (near.length > 1) throw new ToolProblem(`"${wanted}" could be ${near.slice(0, 8).map((x) => x.name).join(", ")}. Which ${what}?`)
      return near[0]
    })()
  if (!found) throw new ToolProblem(`There is no ${what} called "${wanted}". Known: ${list.slice(0, 60).map((x) => x.name).join(", ")}`)
  return found
}

/** One department's data, loaded once per question and only when a tool needs it */
export class Desk {
  readonly db = getServiceClient()
  readonly today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" })
  private cache = new Map<string, Promise<unknown>>()
  constructor(readonly admin: CurrentDepartmentAdmin, private jobId: string | null) {}

  private once<T>(key: string, load: () => Promise<T>): Promise<T> {
    if (!this.cache.has(key)) this.cache.set(key, load())
    return this.cache.get(key) as Promise<T>
  }

  sections = () =>
    this.once("sections", async () => {
      const { data, error } = await this.db.from("sections").select("id, name, year_level, student_count").eq("department_id", this.admin.departmentId).order("name")
      if (error) throw error
      return data as { id: string; name: string; year_level: number; student_count: number }[]
    })
  rooms = () =>
    this.once("rooms", async () => {
      const { data, error } = await this.db.from("classrooms").select("id, name, capacity, room_type").eq("college_id", this.admin.collegeId).order("name")
      if (error) throw error
      return data as { id: string; name: string; capacity: number; room_type: string }[]
    })
  days = () => this.once("days", () => loadDays(this.db, this.admin.collegeId))

  /** Timetables the assistant can work on, newest first */
  timetables = () =>
    this.once("timetables", async (): Promise<WorkingOn[]> => {
      const [{ data, error }, sections] = await Promise.all([
        this.db.from("timetable_jobs").select("id, section_ids, is_published, published_at, created_at, metrics->editor").eq("department_id", this.admin.departmentId).eq("status", "completed").order("created_at", { ascending: false }).limit(30),
        this.sections(),
      ])
      if (error) throw error
      const name = new Map(sections.map((s) => [s.id, s.name]))
      return data
        .filter((j) => j.is_published || !j.published_at)
        .map((j) => {
          const list = ((j.section_ids || []) as string[]).map((id) => name.get(id)).filter(Boolean)
          const when = new Date(j.published_at || j.created_at).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" })
          return { id: j.id as string, published: !!j.is_published, label: `${j.is_published ? "Published" : j.editor ? "Edited draft" : "Draft"}: ${list.slice(0, 4).join(", ")}${list.length > 4 ? ` and ${list.length - 4} more` : ""} (${when})` }
        })
    })

  /** The one chosen on the page, else what is published, else the newest draft */
  working = () =>
    this.once("working", async (): Promise<WorkingOn | null> => {
      const list = await this.timetables()
      return list.find((t) => t.id === this.jobId) ?? list.find((t) => t.published) ?? list[0] ?? null
    })

  board = () =>
    this.once("board", async (): Promise<{ job: EditorJob; rows: SlotRow[]; problem: EditorProblem; slots: EditorSlot[]; board: Board; week: Week }> => {
      const working = await this.working()
      const job = working && (await getEditableJob(this.db, this.admin, working.id))
      if (!job) throw new ToolProblem("This department has no finished timetable yet. Create one on the Create page first.")
      const rows = await getJobSlots(this.db, job)
      const problem = await loadEditorProblem(this.db, this.admin.collegeId, job.section_ids, rows, job.metrics.editor?.teachers || {})
      const { slots } = toEditorSlots(rows, problem.courses, job.metrics.editor?.locks || [])
      const board = new Board(problem, slots)
      return { job, rows, problem, slots, board, week: board.week }
    })
}

// --- reading -------------------------------------------------------------------------------

const dayOf = (value: unknown): number => {
  const d = WEEK_DAYS.findIndex((x) => x.toLowerCase().startsWith(String(value ?? "").trim().toLowerCase().slice(0, 3)))
  if (d < 0 || !value) throw new ToolProblem(`"${value}" is not a day of the week`)
  return d
}
const dateOf = (value: unknown): string => {
  if (!isIsoDate(value)) throw new ToolProblem("Give the date as YYYY-MM-DD")
  return value
}

function classText(board: Board, s: EditorSlot, leave?: "section" | "teacher" | "room"): string {
  const c = board.courses.get(s.course)!
  // Lab batches and combined classes: who teaches which part where
  if (c.link) {
    const rooms = roomsOf(s)
    const parts = c.link.parts.map((p, i) =>
      [c.partSubjects?.[i] ?? c.partNames?.[i] ?? "?", p.batch, leave !== "teacher" ? `by ${board.teacherName(p.facultyId)}` : null, leave !== "room" && rooms[i] ? `in ${board.roomName(rooms[i])}` : null].filter(Boolean).join(" "),
    )
    return `${c.subjectName}${leave !== "section" ? `, ${c.sectionName}` : ""} (${parts.join(" / ")})${s.locked ? " (locked)" : ""}`
  }
  const parts = [c.subjectName]
  if (leave !== "section") parts.push(c.sectionName)
  if (leave !== "teacher") parts.push(teachersOf(s, c).map(board.teacherName).join(" + "))
  if (leave !== "room") parts.push(roomsOf(s).map(board.roomName).join(" + "))
  return `${parts.join(", ")}${s.locked ? " (locked)" : ""}`
}

async function overview(desk: Desk): Promise<Answer> {
  const [sections, working, days] = await Promise.all([desk.sections(), desk.working(), desk.days()])
  const lines = [`${desk.admin.departmentName}: ${plural(sections.length, "class", "classes")}.`]
  if (!working) return { text: `${lines[0]} There is no finished timetable yet. Create one on the Create page.` }
  const { board, job } = await desk.board()
  lines.push(`Timetable: ${working.label}.`)
  const missing = board.missing().reduce((n, m) => n + m.count * m.length, 0)
  const broken = board.problems()
  const idle = board.idlePeriods()
  lines.push(missing === 0 ? "Every class has a time." : `${plural(missing, "period")} of classes have no time yet.`)
  lines.push(broken.length === 0 ? "No rule is broken." : `${plural(broken.length, "class", "classes")} break a rule.`)
  lines.push(`Idle periods a week: ${idle.classes} for classes, ${idle.teachers} for teachers.`)
  const without = sections.filter((s) => !job.section_ids.includes(s.id))
  if (without.length > 0) lines.push(`Not in this timetable: ${without.map((s) => s.name).join(", ")}.`)
  const soon = days.filter((d) => d.to_date >= desk.today && d.from_date <= addDays(desk.today, 30))
  if (soon.length > 0) lines.push(`Next 30 days: ${soon.map((d) => `${d.name} (${DAY_KINDS[d.kind].label}) ${d.from_date}${d.to_date > d.from_date ? ` to ${d.to_date}` : ""}`).join(", ")}.`)
  return { text: lines.join("\n") }
}

async function findProblems(desk: Desk): Promise<Answer> {
  const { board } = await desk.board()
  const lines: string[] = []
  const broken = board.problems()
  if (broken.length > 0) lines.push("Rules broken:", ...broken.slice(0, 25).map((p) => {
    const s = board.slots.get(p.slotId)!
    return `- ${classText(board, s)} at ${placeLabel(s.day, s.start, s.length)}: ${p.texts.join("; ")}`
  }))
  const missing = board.missing()
  // Every session of a group is a course of its own: one line for all of them
  const open = new Map<string, number>()
  for (const m of missing) {
    const c = board.courses.get(m.course)!
    const what = `${c.subjectName} for ${c.sectionName}`
    open.set(what, (open.get(what) ?? 0) + m.count * m.length)
  }
  if (open.size > 0) lines.push("Without a time:", ...[...open].slice(0, 25).map(([what, n]) => `- ${what}: ${plural(n, "period")}`))
  // Days with long gaps are what people complain about first
  const gaps: { text: string; n: number }[] = []
  const scan = (name: string, used: (day: number, p: number) => boolean) => {
    for (let d = 0; d < board.days; d++) {
      const ps = Array.from({ length: board.periods }, (_, i) => i + 1).filter((p) => used(d, p))
      const n = ps.length ? ps[ps.length - 1] - ps[0] + 1 - ps.length : 0
      if (n >= 3) gaps.push({ n, text: `- ${name} waits ${n} periods on ${WEEK_DAYS[d]}` })
    }
  }
  const at = new Set<string>()
  for (const s of board.slots.values()) {
    const c = board.courses.get(s.course)!
    for (let p = s.start; p < s.start + s.length; p++) for (const id of [...sectionsOf(c), ...teachersOf(s, c)]) at.add(`${id}|${s.day}|${p}`)
  }
  for (const s of await desk.sections()) scan(s.name, (d, p) => at.has(`${s.id}|${d}|${p}`))
  for (const f of board.problem.faculty) scan(f.name, (d, p) => at.has(`${f.id}|${d}|${p}`) || !!board.problem.busyFaculty[f.id]?.[`${d}-${p}`])
  if (gaps.length > 0) lines.push("Long waits:", ...gaps.sort((a, b) => b.n - a.n).slice(0, 12).map((g) => g.text))
  return { text: lines.length > 0 ? lines.join("\n") : "Nothing to fix: no rule is broken, every class has a time, and nobody waits three periods or more on a day." }
}

async function getTimetable(desk: Desk, input: { kind: string; name: string; day?: string }): Promise<Answer> {
  const { board, week } = await desk.board()
  const of = input.kind === "class" ? pick(await desk.sections(), input.name, "class") : input.kind === "teacher" ? pick(board.problem.faculty, input.name, "teacher") : pick(await desk.rooms(), input.name, "room")
  const leave = input.kind === "class" ? "section" : (input.kind as "teacher" | "room")
  const own = [...board.slots.values()].filter((s) => {
    const c = board.courses.get(s.course)!
    return (input.kind === "class" ? sectionsOf(c) : input.kind === "teacher" ? teachersOf(s, c) : roomsOf(s)).includes(of.id)
  })
  const elsewhere = input.kind === "teacher" ? board.problem.busyFaculty[of.id] : input.kind === "room" ? board.problem.busyRooms[of.id] : undefined
  // The model cannot know how long a day is, so the periods and the free ones are spelled out
  const times = week.periods.map((p, i) => `P${i + 1} ${startOf(week, i + 1)}–${endOf(week, i + 1)}${week.breaks.some((b) => b.after === i + 1) ? ` [${week.breaks.find((b) => b.after === i + 1)!.name}]` : ""}`)
  const lines = [`Periods: ${times.join(", ")}.`, `${of.name}${"capacity" in of ? ` (${of.capacity} seats, ${of.room_type})` : ""}:`]
  const only = input.day ? dayOf(input.day) : null
  for (let d = 0; d < board.days; d++) {
    if (only !== null && d !== only) continue
    const last = "year_level" in of ? lastPeriod(week, d, Number(of.year_level)) : Math.max(week.days[d] || 0, week.lateDays[d] || 0)
    if (last === 0) {
      lines.push(`- ${WEEK_DAYS[d]}: no classes`)
      continue
    }
    const busy = new Set<number>()
    const here = [
      ...own.filter((s) => s.day === d).map((s) => {
        for (let p = s.start; p < s.start + s.length; p++) busy.add(p)
        return { p: s.start, text: `${periodText(s.start, s.start + s.length - 1)} ${classText(board, s, leave)}` }
      }),
      ...Object.entries(elsewhere ?? {}).filter(([k]) => k.startsWith(`${d}-`)).map(([k, who]) => {
        busy.add(Number(k.slice(2)))
        return { p: Number(k.slice(2)), text: `P${k.slice(2)} with ${who} (other timetable)` }
      }),
    ].sort((a, b) => a.p - b.p)
    const free = Array.from({ length: last }, (_, i) => i + 1).filter((p) => !busy.has(p))
    lines.push(`- ${WEEK_DAYS[d]} (P1–P${last}): ${here.length ? here.map((h) => h.text).join("; ") : "nothing"}. Free: ${free.length ? free.map((p) => `P${p}`).join(", ") : "none"}`)
  }
  if (only !== null && only >= board.days) lines.push(`- ${WEEK_DAYS[only]}: no classes`)
  return { text: lines.join("\n") }
}

async function findFree(desk: Desk, input: { kind: string; day: string; period: number; length?: number; seats?: number; room_type?: string }): Promise<Answer> {
  const { board, week } = await desk.board()
  const d = dayOf(input.day)
  const periods = Array.from({ length: Math.max(1, input.length || 1) }, (_, i) => input.period + i)
  if (periods[0] < 1 || periods[periods.length - 1] > Math.max(lastPeriod(week, d, 0), week.lateDays[d])) throw new ToolProblem(`${WEEK_DAYS[d]} has no classes at that time`)
  const keys = periods.map((p) => `${d}-${p}`)
  const used = new Set<string>()
  for (const s of board.slots.values()) if (s.day === d && periods.some((p) => p >= s.start && p < s.start + s.length)) for (const id of input.kind === "teacher" ? teachersOf(s, board.courses.get(s.course)) : roomsOf(s)) used.add(id)
  const when = `${WEEK_DAYS[d]} ${periodText(periods[0], periods[periods.length - 1])} (${startOf(week, periods[0])}–${endOf(week, periods[periods.length - 1])})`
  if (input.kind === "teacher") {
    const free = board.problem.faculty.filter((f) => !used.has(f.id) && keys.every((k) => !board.problem.busyFaculty[f.id]?.[k] && (!board.problem.availability[f.id] || board.problem.availability[f.id].includes(k))))
    return { text: `Teachers of this timetable who are free on ${when}: ${free.map((f) => f.name).join(", ") || "nobody"}.` }
  }
  const free = (await desk.rooms()).filter((r) => !used.has(r.id) && keys.every((k) => !board.problem.busyRooms[r.id]?.[k]) && r.capacity >= (input.seats || 0) && (!input.room_type || r.room_type === input.room_type))
  return { text: `Rooms free on ${when}${input.seats ? ` with at least ${input.seats} seats` : ""}: ${free.map((r) => `${r.name} (${r.capacity}, ${r.room_type})`).join(", ") || "none"}.` }
}

/** The placed class a person describes, by subject, class and time */
async function findClass(desk: Desk, input: { class: string; subject: string; day?: string; period?: number }) {
  const { board } = await desk.board()
  const section = pick(await desk.sections(), input.class, "class")
  const own = [...board.slots.values()].filter((s) => sectionsOf(board.courses.get(s.course)!).includes(section.id))
  const named = (s: EditorSlot) => board.courses.get(s.course)!
  const key = String(input.subject ?? "").toLowerCase()
  // Without a time, any period of the subject: where it could go is the same question for each
  if (!input.day || !input.period) {
    const any = own.filter((s) => key && (named(s).subjectName.toLowerCase().includes(key) || named(s).subjectCode.toLowerCase().includes(key))).sort((a, b) => a.day - b.day || a.start - b.start)
    if (any.length === 0) throw new ToolProblem(`${section.name} has no subject called "${input.subject}". Give its day and period.`)
    return { slot: any[0], board }
  }
  const d = dayOf(input.day)
  const here = own.filter((s) => s.day === d && s.start <= input.period! && input.period! < s.start + s.length)
  const slot = here.find((s) => !key || named(s).subjectName.toLowerCase().includes(key) || named(s).subjectCode.toLowerCase().includes(key)) ?? (here.length === 1 && !key ? here[0] : undefined)
  if (slot) return { slot, board }
  const same = own.filter((s) => key && (named(s).subjectName.toLowerCase().includes(key) || named(s).subjectCode.toLowerCase().includes(key)))
  throw new ToolProblem(
    `${section.name} has ${here.length ? here.map((s) => named(s).subjectName).join(" and ") : "nothing"} on ${WEEK_DAYS[d]} P${input.period}.${same.length ? ` ${named(same[0]).subjectName} is at ${same.map((s) => placeLabel(s.day, s.start, s.length)).join(", ")}.` : ""}`,
  )
}

async function classMoves(desk: Desk, input: { class: string; subject: string; day: string; period: number; to_day?: string; to_period?: number }): Promise<Answer> {
  const { slot, board } = await findClass(desk, input)
  const all = [...board.targets(slot).values()]
  // One time asked about: say exactly what that time does or why it cannot be used
  let asked: string[] = []
  if (input.to_day && input.to_period) {
    const d = dayOf(input.to_day)
    const t = all.find((x) => x.day === d && x.start === input.to_period)
    const label = placeLabel(d, input.to_period, slot.length)
    asked = [!t ? `${label}: there is no such period.` : t.slots.length > 0 ? `${label} is possible (${t.kind}): ${t.notes.join("; ") || "no side effects"}.` : `${label} is not possible: ${[...new Set(t.notes)].join("; ") || "it is blocked"}.`]
  }
  const good = all.filter((t) => t.slots.length > 0).sort((a, b) => a.penalty - b.penalty)
  const why = new Map<string, number>()
  for (const t of all) if (t.kind === "blocked") for (const n of new Set(t.notes)) why.set(n, (why.get(n) || 0) + 1)
  const kind = { free: "free", swap: "swap", shift: "moves others" } as Record<string, string>
  return {
    text: [
      `${classText(board, slot)}, now ${placeLabel(slot.day, slot.start, slot.length)}:`,
      ...asked,
      ...(good.length > 0 ? good.slice(0, 8).map((t) => `- ${placeLabel(t.day, t.start, slot.length)} (${kind[t.kind]}): ${t.notes.join("; ")}`) : ["- It cannot move anywhere."]),
      `${good.length} of ${all.length} times are possible. Most common reasons against the others: ${[...why].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([t, n]) => `${t} (${n})`).join("; ") || "none"}.`,
    ].join("\n"),
  }
}

async function workload(desk: Desk): Promise<Answer> {
  const { board, week, job, rows } = await desk.board()
  const busy = Object.entries(board.problem.busyFaculty).flatMap(([facultyId, cells]) => Object.keys(cells).map((k) => ({ facultyId, day: Number(k.split("-")[0]), startPeriod: Number(k.split("-")[1]), endPeriod: Number(k.split("-")[1]) })))
  const own = fromSlotRows(rows).filter((s) => job.section_ids.includes(s.sectionId))
  const report = fairnessReport([...own, ...busy], week.periods.length)
  const name = new Map(board.problem.faculty.map((f) => [f.id, f.name]))
  const list = report.faculty.filter((f) => name.has(f.facultyId)).sort((a, b) => b.periods - a.periods)
  return {
    text: [
      `Teaching periods a week, with other departments' classes. Fairness of gaps, late classes and extra days: ${report.jainIndex.toFixed(2)} of 1.`,
      ...list.slice(0, 60).map((f) => {
        const max = board.problem.teacherMax?.[f.facultyId] || week.rules.teacherPerDay
        return `- ${name.get(f.facultyId)}: ${f.periods} periods, ${f.idlePeriods} idle, ${f.latePeriods} late${max ? `, at most ${max} a day` : ""}`
      }),
    ].join("\n"),
  }
}

async function dayReport(desk: Desk, input: { date: string }): Promise<Answer> {
  const date = dateOf(input.date)
  const day = await loadCoverDay(desk.db, desk.admin, date)
  const lines = [`${WEEK_DAYS[day.day]} ${date}:`]
  if (day.closed) return { text: `${lines[0]} ${day.closed.name}. No classes, so nobody needs cover.` }
  const span = (a: number | null, b: number | null) => (a ? periodText(a, b!) : "whole day")
  lines.push(`- Away: ${day.away.map((l) => `${l.teacher} (${span(l.startPeriod, l.endPeriod)}, until ${l.to})`).join(", ") || "nobody"}`)
  if (day.pending.length > 0) lines.push(`- Leave requests waiting: ${day.pending.map((l) => `${l.teacher} ${l.from} to ${l.to}`).join(", ")}`)
  for (const n of day.needs) {
    lines.push(`- ${periodText(n.startPeriod, n.endPeriod)} ${n.subjectName}, ${n.sectionName}, for ${n.absentName}: ${n.cover ? `covered by ${n.cover.name}` : n.suggestions.length ? `needs cover. Best: ${n.suggestions.slice(0, 3).map((s) => `${s.name} (${s.reasons.join(", ")})`).join("; ")}` : "needs cover and nobody is free"}`)
  }
  if (day.needs.length === 0) lines.push("- No class needs cover.")
  return { text: lines.join("\n") }
}

async function feasibility(desk: Desk, input: { classes?: string[] }): Promise<Answer> {
  const sections = await desk.sections()
  const chosen = input.classes?.length ? input.classes.map((c) => pick(sections, c, "class")) : sections
  if (chosen.length === 0) throw new ToolProblem("Add classes under Sections first")
  const r = await diagnose(desk.db, desk.admin.collegeId, chosen.map((s) => s.id), 70_000)
  if ("message" in r) throw new ToolProblem(r.message)
  const names = input.classes?.length ? chosen.map((s) => s.name).join(", ") : "All classes of the department"
  if (r.verdict === "feasible") return { text: `${names} can be scheduled together. The solver found a complete timetable without a clash.` }
  if (r.verdict === "undecided") return { text: r.conflict.length ? `Not everything fits:\n${r.conflict.map((c) => `- ${c.text}`).join("\n")}` : "The solver found no answer in time. Ask about fewer classes." }
  return {
    text: [
      `${names} cannot be scheduled. ${r.conflictMinimal ? "These requirements contradict each other:" : "The reason is among these requirements:"}`, ...r.conflict.map((c) => `- ${c.rule}: ${c.text}`),
      ...(r.fix ? [r.fix.provenCheapest ? "Cheapest fix (proven):" : "Suggested fix:", ...r.fix.actions.map((a) => `- ${a.text}`)] : []),
    ].join("\n"),
  }
}

async function whatIf(desk: Desk, input: { kind: string; name: string; days?: string[]; allow_substitutes?: boolean }): Promise<Answer> {
  const { board, job, rows } = await desk.board()
  const of = input.kind === "teacher" ? pick(board.problem.faculty, input.name, "teacher") : pick(await desk.rooms(), input.name, "room")
  const disruptions = [{ type: input.kind === "teacher" ? ("faculty" as const) : ("room" as const), id: of.id, days: (input.days || []).map(dayOf) }]
  const { linked, payload } = await finishedProblem(desk.db, desk.admin.collegeId, job.section_ids, fromSlotRows(rows), input.allow_substitutes === true)
  const hit = hitsLinked(linked, disruptions)
  if (hit) throw new ToolProblem(hit)
  const r = await callSolver("/repair", { ...payload, disruptions }, 70_000)
  if (!r.success) throw new ToolProblem("The solver found no repair it could verify")
  type Place = { day: number; startPeriod: number; roomId: string; facultyId: string } | null
  const place = (p: Place) => (p ? `${placeLabel(p.day, p.startPeriod)} in ${board.roomName(p.roomId)} with ${board.teacherName(p.facultyId)}` : "no place")
  const when = disruptions[0].days.length ? disruptions[0].days.map((d) => WEEK_DAYS[d]).join(", ") : "the whole week"
  return {
    text: [
      `If ${of.name} is not available on ${when}: ${plural(r.periodsMoved, "period")} move, ${r.periodsSubstituted} need a substitute, ${r.periodsRoomChanged} change room, ${r.periodsLost} are lost.${r.provenMinimal ? " This is proven to be the smallest change." : ""}`,
      ...(r.changes as { sectionName: string; subjectCode: string; from: Place; to: Place }[]).slice(0, 25).map((c) => `- ${c.subjectCode} ${c.sectionName}: ${place(c.from)} → ${place(c.to)}`),
      "Nothing is changed. To use this repair, open Checks → Repair, enter the same and save it.",
    ].join("\n"),
  }
}

// --- suggesting ----------------------------------------------------------------------------

async function proposeMove(desk: Desk, input: { class: string; subject: string; day: string; period: number; to_day: string; to_period: number }): Promise<Answer> {
  const { slot } = await findClass(desk, input)
  const { problem, slots, job } = await desk.board()
  const wanted = { course: slot.course, day: slot.day, start: slot.start, toDay: dayOf(input.to_day), toStart: input.to_period }
  const move = findMove(problem, slots, wanted)
  if ("message" in move) throw new ToolProblem(`Not possible: ${move.message}`)
  const { board, target } = move
  const details = target.slots.map((s) => {
    const before = board.slots.get(s.id)!
    const rooms = (x: EditorSlot) => roomsOf(x).map(board.roomName).join(" + ")
    return `${classText(board, before, "room")}: ${placeLabel(before.day, before.start, before.length)} → ${placeLabel(s.day, s.start, s.length)}${rooms(s) !== rooms(before) ? `, room ${rooms(before)} → ${rooms(s)}` : ""}`
  })
  if (!(job.metrics.editor && !job.published_at)) details.push("Saved as a new draft. Teachers and students see nothing until you publish it.")
  return {
    text: `Suggested, not yet done: ${details.join(". ")} Effect: ${target.notes.join("; ")}.`,
    proposal: {
      title: target.kind === "swap" ? "Swap classes" : target.slots.length > 1 ? `Move ${target.slots.length} classes` : "Move a class",
      details, url: "/api/timetable/editor", body: { action: "move", jobId: job.id, ...wanted, expect: target.slots.map(lockKey) },
    },
  }
}

async function proposeAbsence(desk: Desk, input: { teacher: string; from_date: string; to_date?: string; from_period?: number; to_period?: number }): Promise<Answer> {
  const from = dateOf(input.from_date)
  const to = input.to_date ? dateOf(input.to_date) : from
  if (to < from) throw new ToolProblem("The last day is before the first")
  const { data, error } = await desk.db.from("faculty").select("id, name, code").eq("college_id", desk.admin.collegeId).eq("is_active", true).order("name")
  if (error) throw error
  const teacher = pick(data as Named[], input.teacher, "teacher")
  const part = input.from_period ? { startPeriod: input.from_period, endPeriod: Math.max(input.from_period, input.to_period || input.from_period) } : {}
  const closed = closedOn(await desk.days(), from)
  const details = [`${teacher.name}, ${from}${to > from ? ` to ${to}` : ""}${part.startPeriod ? `, ${periodText(part.startPeriod, part.endPeriod!)}` : ", whole day"}`, ...(closed ? [`${closed.name} is on the first day, so there are no classes then.`] : [])]
  return { text: `Suggested, not yet done: mark as away ${details.join(". ")}. Classes that need cover are known once it is applied.`, proposal: { title: "Mark a teacher as away", details, url: "/api/cover", body: { action: "absent", date: from, to, facultyId: teacher.id, ...part } } }
}

async function proposeCover(desk: Desk, input: { date: string; class?: string; period?: number; teacher?: string }): Promise<Answer> {
  const date = dateOf(input.date)
  const day = await loadCoverDay(desk.db, desk.admin, date)
  const open = day.needs.filter((n) => !n.cover)
  if (open.length === 0) throw new ToolProblem(`No class needs cover on ${date}`)
  if (!input.class && !input.period) {
    const details = open.map((n) => `${periodText(n.startPeriod, n.endPeriod)} ${n.sectionName} ${n.subjectName}: ${n.suggestions[0] ? `first choice ${n.suggestions[0].name}` : "nobody is free"}`)
    return { text: `Suggested, not yet done: cover ${plural(open.length, "class", "classes")} on ${date}. ${details.join(". ")}.`, proposal: { title: `Cover all classes on ${date}`, details: [...details, "Nobody is given two classes at once; a later class may get its next choice."], url: "/api/cover", body: { action: "assignAll", date } } }
  }
  const section = input.class?.toLowerCase().replace(/[\s-]/g, "")
  const need = open.find((n) => (!section || n.sectionName.toLowerCase().replace(/[\s-]/g, "").includes(section)) && (!input.period || (n.startPeriod <= input.period && input.period <= n.endPeriod)))
  if (!need) throw new ToolProblem(`That class does not need cover. Open: ${open.map((n) => `${n.sectionName} ${periodText(n.startPeriod, n.endPeriod)}`).join(", ")}`)
  if (need.suggestions.length === 0) throw new ToolProblem("Nobody is free for this class")
  const s = input.teacher ? pick(need.suggestions.map((x) => ({ ...x, id: x.facultyId })), input.teacher, "free teacher") : need.suggestions[0]
  const details = [`${periodText(need.startPeriod, need.endPeriod)} ${need.sectionName} ${need.subjectName}, for ${need.absentName}`, `${s.name}: ${s.reasons.join(", ")}`]
  return { text: `Suggested, not yet done: ${details.join(". ")}.`, proposal: { title: `Cover by ${s.name}`, details, url: "/api/cover", body: { action: "assign", date, key: need.key, facultyId: s.facultyId } } }
}

// --- the list ------------------------------------------------------------------------------

export interface Tool {
  name: string
  /** Shown while it runs */
  doing: string
  description: string
  properties: Record<string, object>
  required: string[]
  // Inputs are checked against the schema above before run (see checkInput in chat.ts)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  run: (desk: Desk, input: any) => Promise<Answer>
}

const str = (description: string) => ({ type: "string", description })
const num = (description: string) => ({ type: "integer", description })
const DAY = { type: "string", enum: WEEK_DAYS }
const THE_CLASS = { class: str("Class name, e.g. CSE-A"), subject: str("Subject name or code; empty if unknown"), day: { ...DAY, description: "Day it is on now" }, period: num("Period it is in now") }

export const TOOLS: Tool[] = [
  { name: "overview", doing: "Looking at the department", description: "State of the department and of the timetable being worked on: missing classes, broken rules, idle periods, coming holidays.", properties: {}, required: [], run: overview },
  { name: "find_problems", doing: "Checking the timetable", description: "Everything worth fixing in the timetable: broken rules, classes without a time, long waits of classes and teachers.", properties: {}, required: [], run: findProblems },
  { name: "get_timetable", doing: "Reading a timetable", description: "The week of one class, teacher or room, with classes of other departments and the free periods of each day.", properties: { kind: { type: "string", enum: ["class", "teacher", "room"] }, name: str("Name or code"), day: { ...DAY, description: "Only this day; leave out for the whole week" } }, required: ["kind", "name"], run: getTimetable },
  { name: "find_free", doing: "Looking for who and what is free", description: "Teachers or rooms that are free at a weekly time. For a teacher who is away on a date use day_report instead, which ranks who can cover.", properties: { kind: { type: "string", enum: ["teacher", "room"] }, day: DAY, period: num("First period"), length: num("Periods in a row, default 1"), seats: num("Rooms only: least seats"), room_type: { type: "string", enum: ["theory", "lab"] } }, required: ["kind", "day", "period"], run: findFree },
  { name: "class_moves", doing: "Trying every time of the week", description: "Where one class could move, best first, what each move does to others, and why other times are impossible. Give to_day and to_period to check one time.", properties: { ...THE_CLASS, day: { ...DAY, description: "Day it is on now; may be left out if the subject is given" }, period: num("Period it is in now; may be left out if the subject is given"), to_day: { ...DAY, description: "Only to check one time: its day" }, to_period: num("Only to check one time: its first period") }, required: ["class", "subject"], run: classMoves },
  { name: "teacher_workload", doing: "Adding up workloads", description: "Periods, idle periods and late classes of every teacher, and how evenly they are shared.", properties: {}, required: [], run: workload },
  { name: "day_report", doing: "Looking at the day", description: "One date: holidays, who is away, which classes need cover and the best teachers for each.", properties: { date: str("YYYY-MM-DD") }, required: ["date"], run: dayReport },
  { name: "check_feasibility", doing: "Asking the solver for a proof", description: "Proves whether classes can be scheduled at all with their subjects, teachers and rooms and, if not, names the contradiction and the cheapest fix. Does not need a timetable. Takes up to a minute.", properties: { classes: { type: "array", items: { type: "string" }, description: "Class names; empty for the whole department" } }, required: ["classes"], run: feasibility },
  { name: "what_if_unavailable", doing: "Computing the smallest repair", description: "What would have to change if a teacher or room were not available on some weekdays for a long time (resignation, long leave, closed lab). Computes the smallest repair; changes nothing. Takes up to a minute.", properties: { kind: { type: "string", enum: ["teacher", "room"] }, name: str("Name"), days: { type: "array", items: DAY, description: "Weekdays; empty for the whole week" }, allow_substitutes: { type: "boolean", description: "Other teachers of the subject may take over" } }, required: ["kind", "name", "days", "allow_substitutes"], run: whatIf },
  { name: "propose_move", doing: "Preparing a move", description: "Prepares moving one class to another time, with the swap or pushes this needs. The person gets a card and decides. Use class_moves first unless they named the new time.", properties: { ...THE_CLASS, to_day: { ...DAY, description: "New day" }, to_period: num("New first period") }, required: ["class", "subject", "day", "period", "to_day", "to_period"], run: proposeMove },
  { name: "propose_absence", doing: "Preparing the absence", description: "Prepares marking a teacher as away on dates. The person gets a card and decides.", properties: { teacher: str("Name"), from_date: str("YYYY-MM-DD"), to_date: str("YYYY-MM-DD, same as from_date for one day"), from_period: num("Only for part of a day"), to_period: num("Only for part of a day") }, required: ["teacher", "from_date", "to_date"], run: proposeAbsence },
  { name: "propose_cover", doing: "Preparing cover", description: "Prepares cover for one class on a date, or for all open classes when class and period are left out. The absence must be recorded first.", properties: { date: str("YYYY-MM-DD"), class: str("Class name"), period: num("Period"), teacher: str("Who should cover; leave out for the best choice") }, required: ["date"], run: proposeCover },
]

/** Questions with a button: answered directly, without the language model */
export const QUICK: Record<string, (desk: Desk) => Promise<Answer>> = {
  overview: overview,
  problems: findProblems,
  today: (desk) => dayReport(desk, { date: desk.today }),
  workload: workload,
  feasible: (desk) => feasibility(desk, {}),
}

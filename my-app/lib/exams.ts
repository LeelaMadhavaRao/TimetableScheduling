// Exam timetables: which paper on which day, who sits in which room, and who invigilates.
// No database and no React here, so the same code runs on the server and in tests (npm test).
//
// A sitting is one date and session, written "2026-03-02|0". Hard rules: a class never has two
// papers at once, everyone has a seat, each room has its invigilators. Wishes: one exam a day,
// and days in between to study.

import { addDays, dayIndex } from "./cover.ts"

/** "22CS2" before "22CS10" */
export const naturalOrder = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true, sensitivity: "base" })

export interface ExamSession {
  name: string
  /** "HH:MM", 24 hours */
  start: string
  end: string
}

export interface ExamSetup {
  from: string
  to: string
  sessions: ExamSession[]
  /** 0 = Monday; days of the week with exams */
  weekdays: number[]
  sectionIds: string[]
  roomIds: string[]
  invigilatorIds: string[]
  /** Papers left out, by key */
  without: string[]
  /** Share of the seats used, 0.5 = every other seat */
  seats: number
  perRoom: number
  onePerDay: boolean
}

export interface ExamPaper {
  /** "s:subjectId" */
  key: string
  name: string
  code: string
  sectionIds: string[]
  subjectIds: string[]
}

export interface ExamData {
  papers: ExamPaper[]
  sections: { id: string; name: string; students: number }[]
  rooms: { id: string; name: string; capacity: number }[]
  teachers: { id: string; name: string; subjectIds: string[] }[]
  /** Dates without exams, with the reason */
  closed: Record<string, string>
  /** "roomId or teacherId" -> sittings when they are needed elsewhere */
  busy: Record<string, string[]>
}

export type Assign = Record<string, string>

export interface ExamSeats {
  paper: string
  sectionId: string
  section: string
  first: string
  last: string
  count: number
}
export interface ExamRoom {
  id: string
  name: string
  seats: ExamSeats[]
  invigilators: { id: string; name: string }[]
}
export interface ExamSitting {
  date: string
  session: number
  papers: string[]
  rooms: ExamRoom[]
}
export interface ExamPlan {
  assign: Assign
  papers: ExamPaper[]
  sessions: ExamSession[]
  sittings: ExamSitting[]
  /** Papers without a date and everything else a person should look at */
  problems: string[]
}

export const MAX_DAYS = 60
export const sittingKey = (date: string, session: number) => `${date}|${session}`
export const readSitting = (key: string) => ({ date: key.slice(0, 10), session: Number(key.slice(11)) })

/** All sittings of the exam period, in order */
export function sittings(setup: ExamSetup, closed: Record<string, string>): string[] {
  const out: string[] = []
  for (let d = setup.from, n = 0; d <= setup.to && n < MAX_DAYS; d = addDays(d, 1), n++) {
    if (!setup.weekdays.includes(dayIndex(d)) || closed[d]) continue
    for (let i = 0; i < setup.sessions.length; i++) out.push(sittingKey(d, i))
  }
  return out
}

const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000)

/** What a sitting can hold: free rooms, biggest first, and free invigilators */
class Hall {
  private rooms = new Map<string, ExamData["rooms"]>()
  private staff = new Map<string, number>()
  readonly busy: Map<string, Set<string>>
  constructor(readonly setup: ExamSetup, readonly data: ExamData) {
    this.busy = new Map(Object.entries(data.busy).map(([id, keys]) => [id, new Set(keys)]))
  }
  seatsOf = (capacity: number) => Math.max(1, Math.floor(capacity * this.setup.seats))
  isFree = (id: string, key: string) => !this.busy.get(id)?.has(key)
  freeRooms(key: string) {
    let list = this.rooms.get(key)
    if (!list) {
      list = this.data.rooms.filter((r) => this.isFree(r.id, key)).sort((a, b) => b.capacity - a.capacity || naturalOrder(a.name, b.name))
      this.rooms.set(key, list)
    }
    return list
  }
  freeStaff(key: string) {
    if (!this.staff.has(key)) this.staff.set(key, this.data.teachers.filter((t) => this.isFree(t.id, key)).length)
    return this.staff.get(key)!
  }
  /** Why this many students cannot sit here, or null */
  problem(key: string, students: number): string | null {
    let left = students
    let used = 0
    for (const r of this.freeRooms(key)) {
      if (left <= 0) break
      left -= this.seatsOf(r.capacity)
      used++
    }
    if (left > 0) return `only ${students - left} of ${students} seats are free`
    if (used * this.setup.perRoom > this.freeStaff(key)) return `${used} rooms need ${used * this.setup.perRoom} invigilators and ${this.freeStaff(key)} are free`
    return null
  }
}

const studentsOf = (p: ExamPaper, data: ExamData) => p.sectionIds.reduce((n, id) => n + (data.sections.find((s) => s.id === id)?.students ?? 0), 0)

/** Why a paper cannot be in a sitting next to the papers already there, or null */
function conflict(p: ExamPaper, key: string, assign: Assign, setup: ExamSetup, papers: Map<string, ExamPaper>, data: ExamData, hall: Hall, size: Map<string, number>): string | null {
  const { date } = readSitting(key)
  let students = size.get(p.key)!
  for (const [other, at] of Object.entries(assign)) {
    if (other === p.key || at.slice(0, 10) !== date) continue
    const o = papers.get(other)
    if (!o) continue
    if (at === key) students += size.get(other)!
    if (at !== key && !setup.onePerDay) continue
    const shared = p.sectionIds.find((id) => o.sectionIds.includes(id))
    if (shared) return `${data.sections.find((s) => s.id === shared)?.name ?? "A class"} has ${o.name} ${at === key ? "then" : "that day"}`
  }
  return hall.problem(key, students)
}

/** Lower is better: exams close together cost most, for the class with the tightest plan as well */
function cost(assign: Assign, papers: Map<string, ExamPaper>, sectionIds: string[]): number {
  const dates = new Map<string, string[]>(sectionIds.map((id) => [id, []]))
  for (const [k, at] of Object.entries(assign)) for (const id of papers.get(k)!.sectionIds) dates.get(id)?.push(at)
  let total = 0
  for (const list of dates.values()) {
    list.sort()
    for (let i = 1; i < list.length; i++) {
      const gap = daysBetween(list[i - 1].slice(0, 10), list[i].slice(0, 10))
      total += gap === 0 ? 60 : 20 / (gap * gap)
    }
  }
  return total
}

/** Finds dates for all papers: several random starts, each improved by moving and swapping papers */
export function solveExams(setup: ExamSetup, data: ExamData, seed = 1, starts = 12): { assign: Assign; missing: { key: string; reason: string }[] } {
  const papers = new Map(data.papers.filter((p) => !setup.without.includes(p.key)).map((p) => [p.key, p]))
  const size = new Map([...papers.values()].map((p) => [p.key, studentsOf(p, data)]))
  const hall = new Hall(setup, data)
  const all = sittings(setup, data.closed)
  const keys = [...papers.keys()]
  const can = (k: string, at: string, assign: Assign) => conflict(papers.get(k)!, at, assign, setup, papers, data, hall, size) === null
  let state = seed * 7919 + 13
  const rnd = () => {
    state = (state * 1103515245 + 12345) % 2147483648
    return state / 2147483648
  }
  const load = new Map(setup.sectionIds.map((id) => [id, keys.filter((k) => papers.get(k)!.sectionIds.includes(id)).length]))
  const weight = (k: string) => papers.get(k)!.sectionIds.length * 100 + Math.max(0, ...papers.get(k)!.sectionIds.map((id) => load.get(id) ?? 0)) * 10 + size.get(k)! / 100
  let best: { assign: Assign; missing: string[]; cost: number } | null = null

  for (let s = 0; s < starts; s++) {
    const order = [...keys].sort((a, b) => weight(b) * (1 + rnd() * 0.3 * Math.min(1, s)) - weight(a) * (1 + rnd() * 0.3 * Math.min(1, s)))
    const assign: Assign = {}
    const missing: string[] = []
    for (const k of order) {
      const options = all.filter((at) => can(k, at, assign)).map((at) => ({ at, c: cost({ ...assign, [k]: at }, papers, setup.sectionIds) + rnd() * (s === 0 ? 0.01 : 2) }))
      options.sort((a, b) => a.c - b.c)
      if (options.length > 0) assign[k] = options[0].at
      else {
        // Make room: move one paper that is in the way somewhere else
        const moved = all.some((at) =>
          Object.keys(assign).some((o) => {
            const from = assign[o]
            if (from.slice(0, 10) !== at.slice(0, 10)) return false
            delete assign[o]
            if (can(k, at, assign)) {
              assign[k] = at
              const to = all.find((x) => x !== from && can(o, x, assign))
              if (to) {
                assign[o] = to
                return true
              }
              delete assign[k]
            }
            assign[o] = from
            return false
          }),
        )
        if (!moved) missing.push(k)
      }
    }
    // Steepest moves and swaps until nothing helps
    let now = cost(assign, papers, setup.sectionIds)
    for (let improved = true, round = 0; improved && round < 60; round++) {
      improved = false
      for (const k of Object.keys(assign)) {
        const from = assign[k]
        let to: { c: number; at: string; other?: string } = { c: now - 0.001, at: from }
        for (const at of all) {
          if (at === from || !can(k, at, assign)) continue
          assign[k] = at
          const c = cost(assign, papers, setup.sectionIds)
          if (c < to.c) to = { c, at }
          assign[k] = from
        }
        for (const other of Object.keys(assign)) {
          const there = assign[other]
          if (other <= k || there === from) continue
          assign[k] = there
          assign[other] = from
          if (can(k, there, assign) && can(other, from, assign)) {
            const c = cost(assign, papers, setup.sectionIds)
            if (c < to.c) to = { c, at: there, other }
          }
          assign[k] = from
          assign[other] = there
        }
        if (to.at === from) continue
        if (to.other) assign[to.other] = from
        assign[k] = to.at
        now = to.c
        improved = true
      }
    }
    if (!best || missing.length < best.missing.length || (missing.length === best.missing.length && now < best.cost)) best = { assign, missing, cost: now }
  }

  const { assign, missing } = best ?? { assign: {}, missing: keys }
  return {
    assign,
    missing: missing.map((key) => {
      if (all.length === 0) return { key, reason: "there are no exam days between these dates" }
      const alone = all.map((at) => hall.problem(at, size.get(key)!))
      if (alone.every(Boolean)) return { key, reason: alone[0]! }
      return { key, reason: setup.onePerDay ? "there are not enough days. Add days, or allow two exams a day" : "every sitting already has an exam of these classes or is full" }
    }),
  }
}

/** Rooms and invigilators for fixed dates. The same dates always give the same plan. */
export function buildPlan(setup: ExamSetup, data: ExamData, assign: Assign, missing: { key: string; reason: string }[] = []): ExamPlan {
  const papers = data.papers.filter((p) => !setup.without.includes(p.key))
  const byKey = new Map(papers.map((p) => [p.key, p]))
  const hall = new Hall(setup, data)
  const section = new Map(data.sections.map((s) => [s.id, s]))
  const problems: string[] = []
  const duty = new Map<string, number>()
  const onDay = new Map<string, number>()
  const out: ExamSitting[] = []
  const used = [...new Set(Object.entries(assign).filter(([k]) => byKey.has(k)).map(([, at]) => at))].sort()
  const label = (at: string) => `${readable(readSitting(at).date)}, ${setup.sessions[readSitting(at).session]?.name ?? "session"}`

  for (const at of used) {
    const { date, session } = readSitting(at)
    const here = papers.filter((p) => assign[p.key] === at)
    // Seat numbers class after class, through the rooms from big to small
    const queue = here.flatMap((p) => p.sectionIds.map((id) => ({ paper: p.key, section: section.get(id)!, at: 0 }))).filter((q) => q.section && q.section.students > 0)
    const rooms: ExamRoom[] = []
    for (const r of hall.freeRooms(at)) {
      let free = hall.seatsOf(r.capacity)
      const seats: ExamSeats[] = []
      while (free > 0 && queue.length > 0) {
        const q = queue[0]
        const total = q.section.students
        const n = Math.min(free, total - q.at)
        const name = (i: number) => `No. ${i + 1}`
        seats.push({ paper: q.paper, sectionId: q.section.id, section: q.section.name, first: name(q.at), last: name(q.at + n - 1), count: n })
        q.at += n
        free -= n
        if (q.at >= total) queue.shift()
      }
      if (seats.length > 0) rooms.push({ id: r.id, name: r.name, seats, invigilators: [] })
      if (queue.length === 0) break
    }
    const unseated = queue.reduce((n, q) => n + q.section.students - q.at, 0)
    if (unseated > 0) problems.push(`${label(at)}: ${unseated} students have no seat`)
    for (const id of new Set(here.flatMap((p) => p.sectionIds))) {
      const both = here.filter((p) => p.sectionIds.includes(id))
      if (both.length > 1) problems.push(`${label(at)}: ${section.get(id)?.name} has ${both.map((p) => p.name).join(" and ")} at the same time`)
    }

    const busyHere = new Set<string>()
    let short = 0
    for (let n = 0; n < setup.perRoom; n++) {
      for (const room of rooms) {
        const subjects = new Set(room.seats.flatMap((s) => byKey.get(s.paper)!.subjectIds))
        // Fewest duties first; not the second duty of the day; not the teacher's own subject
        const score = (t: ExamData["teachers"][number]) => (duty.get(t.id) || 0) * 10 + (onDay.get(`${t.id}|${date}`) || 0) * 15 + (t.subjectIds.some((x) => subjects.has(x)) ? 25 : 0)
        const t = data.teachers.filter((x) => !busyHere.has(x.id) && hall.isFree(x.id, at)).sort((a, b) => score(a) - score(b) || naturalOrder(a.name, b.name))[0]
        if (!t) {
          short++
          continue
        }
        busyHere.add(t.id)
        duty.set(t.id, (duty.get(t.id) || 0) + 1)
        onDay.set(`${t.id}|${date}`, (onDay.get(`${t.id}|${date}`) || 0) + 1)
        room.invigilators.push({ id: t.id, name: t.name })
      }
    }
    if (short > 0) problems.push(`${label(at)}: ${short} more invigilator${short === 1 ? " is" : "s are"} needed`)
    out.push({ date, session, papers: here.map((p) => p.key), rooms })
  }

  const why = new Map(missing.map((m) => [m.key, m.reason]))
  for (const p of papers) {
    if (!assign[p.key]) problems.unshift(`${p.name} has no date: ${why.get(p.key) ?? "choose one below"}`)
    else if (data.closed[assign[p.key].slice(0, 10)]) problems.push(`${p.name} is on ${readable(assign[p.key].slice(0, 10))}, which is ${data.closed[assign[p.key].slice(0, 10)]}`)
  }
  if (setup.onePerDay) {
    for (const s of data.sections) {
      const perDay = new Map<string, number>()
      for (const p of papers) if (p.sectionIds.includes(s.id) && assign[p.key]) perDay.set(assign[p.key].slice(0, 10), (perDay.get(assign[p.key].slice(0, 10)) || 0) + 1)
      for (const [d, n] of perDay) if (n > 1) problems.push(`${s.name} has ${n} exams on ${readable(d)}`)
    }
  }
  return { assign, papers, sessions: setup.sessions, sittings: out, problems }
}

/** For the "move" menu of a paper: every sitting, with what speaks against it */
export function moveOptions(setup: ExamSetup, data: ExamData, assign: Assign, key: string): { at: string; problem: string | null }[] {
  const papers = new Map(data.papers.filter((p) => !setup.without.includes(p.key)).map((p) => [p.key, p]))
  const p = papers.get(key)
  if (!p) return []
  const size = new Map([...papers.values()].map((x) => [x.key, studentsOf(x, data)]))
  const hall = new Hall(setup, data)
  return sittings(setup, data.closed).map((at) => ({ at, problem: conflict(p, at, assign, setup, papers, data, hall, size) }))
}

export const readable = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" })

/** What is wrong with a setup from a form, or the cleaned setup */
export function readSetup(value: unknown): { setup: ExamSetup } | { message: string } {
  const v = (value ?? {}) as Record<string, unknown>
  const iso = (x: unknown): x is string => typeof x === "string" && /^\d{4}-\d{2}-\d{2}$/.test(x) && !Number.isNaN(Date.parse(`${x}T00:00:00Z`))
  const ids = (x: unknown) => [...new Set((Array.isArray(x) ? x : []).filter((i): i is string => typeof i === "string"))].slice(0, 500)
  if (!iso(v.from) || !iso(v.to) || v.to < v.from) return { message: "Choose the first and last exam day" }
  if (daysBetween(v.from, v.to) >= MAX_DAYS) return { message: `Exams can run for at most ${MAX_DAYS} days` }
  const list = Array.isArray(v.sessions) ? v.sessions : []
  if (list.length < 1 || list.length > 4) return { message: "Use 1 to 4 sessions a day" }
  const sessions: ExamSession[] = []
  for (const s of list) {
    if (![s?.start, s?.end].every((t) => typeof t === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(t)) || s.end <= s.start) return { message: "Each session needs a start and a later end" }
    if (sessions.length > 0 && s.start < sessions[sessions.length - 1].end) return { message: "Sessions overlap" }
    sessions.push({ name: String(s.name || `Session ${sessions.length + 1}`).slice(0, 30), start: s.start, end: s.end })
  }
  const setup: ExamSetup = {
    from: v.from, to: v.to, sessions,
    weekdays: [...new Set((Array.isArray(v.weekdays) ? v.weekdays : []).filter((d): d is number => Number.isInteger(d) && d >= 0 && d <= 6))].sort(),
    sectionIds: ids(v.sectionIds), roomIds: ids(v.roomIds), invigilatorIds: ids(v.invigilatorIds), without: ids(v.without),
    seats: typeof v.seats === "number" && v.seats >= 0.2 && v.seats <= 1 ? v.seats : 0.5,
    perRoom: v.perRoom === 2 ? 2 : 1,
    onePerDay: v.onePerDay !== false,
  }
  if (setup.weekdays.length === 0) return { message: "Choose at least one day of the week" }
  if (setup.sectionIds.length === 0) return { message: "Choose at least one class" }
  if (setup.roomIds.length === 0) return { message: "Choose at least one room" }
  if (setup.invigilatorIds.length === 0) return { message: "Choose at least one invigilator" }
  return { setup }
}

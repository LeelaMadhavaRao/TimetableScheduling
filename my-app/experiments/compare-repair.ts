// Exact repair (ilp-solver /repair) against the existing incremental rescheduler, on the
// same published timetables and the same disruptions.
//
//   ILP_SOLVER_URL=http://localhost:8000 npm run experiment:repair
//   DATASET=large SCENARIOS=3 npm run experiment:repair
//   PUBLISHED=file.json ...   reuse the published timetables of an earlier run (written if missing)
//
// Both results are scored here, from their slots alone, with the project's own constraint
// evaluator, so neither method reports its own numbers.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { setSolverUrl, silently } from "../supabase/functions/_shared/base-generator.ts"
import { computeRoomCaps } from "../supabase/functions/_shared/capacity.ts"
import { buildSchedulingContext, evaluateHardConstraints } from "../supabase/functions/_shared/constraints.ts"
import { computeObjectives, weightedQuality } from "../supabase/functions/_shared/metrics.ts"
import { runBaseStage, runOptimizeStage } from "../supabase/functions/_shared/pipeline.ts"
import { Disruption, runIncrementalReschedule } from "../supabase/functions/_shared/rescheduler.ts"
import {
  buildOccupancy,
  ClassroomOption,
  CourseAssignment,
  createRng,
  FacultyAvailabilitySlot,
  mergeOccupancy,
  Occupancy,
  slotKey,
  TimetableSlot,
} from "../supabase/functions/_shared/scheduling-types.ts"
import { SRKR_DATASET } from "./dataset.ts"
import { buildLargeDataset } from "./large-dataset.ts"

const SOLVER = process.env.ILP_SOLVER_URL || "http://localhost:8000"
const SCENARIOS = Number(process.env.SCENARIOS || 20) // per department and disruption type
const DATA = process.env.DATASET === "large" ? buildLargeDataset() : SRKR_DATASET
setSolverUrl(SOLVER)

const rooms: ClassroomOption[] = DATA.rooms.map((r) => ({ id: r.name, name: r.name, capacity: r.capacity, roomType: r.type }))
const availability: FacultyAvailabilitySlot[] = DATA.faculty.flatMap((f) =>
  (f.availability || []).map((a) => ({ facultyId: f.code, dayOfWeek: a.day as any, startPeriod: a.start as any, endPeriod: a.end as any })),
)
const subjects = new Map(DATA.subjects.map((s) => [s.code, s]))
const inChunk = (chunk: string, s: { dept: string; year: number }) => {
  const [dept, year] = chunk.split(":")
  return s.dept === dept && (!year || s.year === Number(year))
}
const coursesFor = (chunk: string): CourseAssignment[] =>
  DATA.sections.filter((s) => inChunk(chunk, s)).flatMap((s) =>
    Object.entries(s.courses).map(([code, faculty]) => ({
      sectionId: s.name, sectionName: s.name, subjectId: code, subjectName: subjects.get(code)!.name, subjectCode: code,
      subjectType: subjects.get(code)!.type, periodsPerWeek: subjects.get(code)!.periods, facultyId: faculty, facultyCode: faculty,
      studentCount: s.students, yearLevel: s.year,
    })),
  )
const occupancyOf = (slots: TimetableSlot[]): Occupancy =>
  buildOccupancy(slots.map((s) => ({ faculty_id: s.facultyId, classroom_id: s.classroomId, day_of_week: s.day, start_period: s.startPeriod, end_period: s.endPeriod })))
const asCells = (m: Map<string, Set<string>>) => Object.fromEntries([...m].map(([id, keys]) => [id, [...keys].map((k) => k.split("-").map(Number))]))

/** Teaching periods as "course@day-period" -> room */
function periodMap(slots: TimetableSlot[]): Map<string, string> {
  const out = new Map<string, string>()
  for (const s of slots) for (let p = s.startPeriod; p <= s.endPeriod; p++) out.set(`${s.sectionId}|${s.subjectId}@${slotKey(s.day, p)}`, s.classroomId)
  return out
}

function score(before: TimetableSlot[], after: TimetableSlot[], courses: CourseAssignment[], occupancy: Occupancy, ds: Disruption[]) {
  let occ = occupancy
  for (const d of ds) {
    const keys = new Set(d.days.flatMap((day) => [1, 2, 3, 4, 5, 6, 7, 8].map((p) => slotKey(day, p))))
    occ = mergeOccupancy(occ, { facultyBusy: new Map(d.type === "faculty" ? [[d.facultyId, keys]] : []), roomBusy: new Map(d.type === "room" ? [[d.roomId, keys]] : []) })
  }
  const ctx = buildSchedulingContext(courses, rooms, availability, occ)
  const hard = evaluateHardConstraints(after, ctx)
  const [a, b] = [periodMap(before), periodMap(after)]
  let moved = 0
  let roomOnly = 0
  for (const [k, room] of b) {
    if (!a.has(k)) moved++
    else if (a.get(k) !== room) roomOnly++
  }
  return {
    lost: hard.coverageDeficitPeriods,
    violations: hard.totalViolations - hard.coverageDeficitPeriods,
    moved,
    roomOnly,
    quality: weightedQuality(computeObjectives(after, ctx)),
  }
}

interface Row {
  chunk: string
  kind: string
  affected: number
  greedy: ReturnType<typeof score> & { ms: number }
  exact: ReturnType<typeof score> & { ms: number; proven: boolean; method: string }
}

async function main() {
  const cache = process.env.PUBLISHED
  const cached = cache && existsSync(cache)
  const published = new Map<string, TimetableSlot[]>(cached ? JSON.parse(readFileSync(cache, "utf8")) : [])
  let committed: TimetableSlot[] = []
  for (const [i, chunk] of cached ? [] : DATA.scheduleOrder.entries()) {
    const occupancy = occupancyOf(committed)
    const later = DATA.scheduleOrder.slice(i + 1).flatMap(coursesFor)
    occupancy.roomCaps = computeRoomCaps(rooms, occupancy, {
      theoryPeriods: later.filter((c) => c.subjectType === "theory").reduce((a, c) => a + c.periodsPerWeek, 0),
      labBlocks: later.filter((c) => c.subjectType === "lab").length,
    })
    const courses = coursesFor(chunk)
    const base = await silently(() => runBaseStage("enhanced", courses, rooms, availability, occupancy))
    const done = await silently(() => runOptimizeStage("enhanced", base.slots, base.seeds, buildSchedulingContext(courses, rooms, availability, occupancy)))
    published.set(chunk, done.finalSlots)
    committed = committed.concat(done.finalSlots)
    console.log(`published ${chunk}: ${done.finalSlots.length} slots, ${done.final.hard.totalViolations} violations`)
  }

  if (cache && !cached) writeFileSync(cache, JSON.stringify([...published]))

  if (process.env.DUMP) {
    const chunk = DATA.scheduleOrder[0]
    const occ = occupancyOf([...published].filter(([c]) => c !== chunk).flatMap(([, s]) => s))
    writeFileSync(process.env.DUMP, JSON.stringify({ courses: coursesFor(chunk), rooms, availability, busyFaculty: asCells(occ.facultyBusy), busyRooms: asCells(occ.roomBusy), currentSlots: published.get(chunk) }))
  }

  const rng = createRng(11)
  const pick = <T,>(xs: T[], n: number) => {
    const pool = [...xs]
    const out: T[] = []
    while (pool.length && out.length < n) out.push(pool.splice(Math.floor(rng() * pool.length), 1)[0])
    return out
  }
  const rows: Row[] = []
  for (const chunk of DATA.scheduleOrder) {
    const current = published.get(chunk)!
    const courses = coursesFor(chunk)
    const occupancy = occupancyOf([...published].filter(([c]) => c !== chunk).flatMap(([, s]) => s))
    const distinct = (key: (s: TimetableSlot) => string) => [...new Set(current.map((s) => `${key(s)}|${s.day}`))].sort().map((k) => k.split("|"))
    const scenarios: { kind: string; ds: Disruption[] }[] = [
      ...pick(distinct((s) => s.facultyId), SCENARIOS).map(([f, d]) => ({ kind: "teacher, 1 day", ds: [{ type: "faculty" as const, facultyId: f, days: [+d] }] })),
      ...pick(distinct((s) => s.classroomId), SCENARIOS).map(([r, d]) => ({ kind: "room, 1 day", ds: [{ type: "room" as const, roomId: r, days: [+d] }] })),
    ]
    for (const { kind, ds } of scenarios) {
      const d = ds[0]
      const affected = current.filter((s) => d.days.includes(s.day) && (d.type === "faculty" ? s.facultyId === d.facultyId : s.classroomId === d.roomId))
      const t0 = Date.now()
      const greedy = await silently(() => runIncrementalReschedule({ currentSlots: current, courses, rooms, availability, occupancy, disruption: d }))
      const greedyMs = Date.now() - t0
      let t1 = Date.now()
      const request = {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          courses, rooms, availability, busyFaculty: asCells(occupancy.facultyBusy), busyRooms: asCells(occupancy.roomBusy), currentSlots: current,
          disruptions: ds.map((x) => ({ type: x.type, id: x.type === "faculty" ? x.facultyId : x.roomId, days: x.days })),
        }),
      }
      // The rescheduler above blocks Node long enough for an idle connection to expire
      // unnoticed, so a dropped request is sent again and timed from its second start
      const response = await fetch(`${SOLVER}/repair`, request).catch(() => {
        t1 = Date.now()
        return fetch(`${SOLVER}/repair`, request)
      })
      const exact = await response.json()
      if (!response.ok || !exact.success) throw new Error(`repair failed: ${JSON.stringify(exact).slice(0, 400)}`)
      rows.push({
        chunk,
        kind,
        affected: affected.reduce((a, s) => a + s.endPeriod - s.startPeriod + 1, 0),
        greedy: { ...score(current, greedy.slots, courses, occupancy, ds), ms: greedyMs },
        exact: { ...score(current, exact.slots, courses, occupancy, ds), ms: Date.now() - t1, proven: exact.provenMinimal, method: exact.method },
      })
    }
    console.log(`${chunk}: ${rows.filter((r) => r.chunk === chunk).length} disruptions repaired`)
  }

  const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length)
  const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0
  const lines = [
    `# Minimal-change repair: incremental rescheduler vs exact CP-SAT - ${DATA.title}`,
    "",
    `${rows.length} disruptions, at most ${SCENARIOS} per department and type, drawn with a fixed seed. Teacher cover is switched off in both methods. Scores are computed from the returned slots by \`constraints.ts\`.`,
    "",
    "| Disruption | Cases | Metric | Incremental | Exact |",
    "|---|---:|---|---:|---:|",
  ]
  for (const kind of [...new Set(rows.map((r) => r.kind))]) {
    const rs = rows.filter((r) => r.kind === kind)
    const add = (label: string, g: string, e: string) => lines.push(`| ${kind} | ${rs.length} | ${label} | ${g} | ${e} |`)
    const both = (label: string, f: (x: Row["greedy"]) => number, d = 2) => add(label, mean(rs.map((r) => f(r.greedy))).toFixed(d), mean(rs.map((r) => f(r.exact))).toFixed(d))
    const full = (m: "greedy" | "exact") => `${rs.filter((r) => r[m].lost === 0 && r[m].violations === 0).length}/${rs.length}`
    add("Fully repaired", full("greedy"), full("exact"))
    both("Periods lost (mean)", (x) => x.lost)
    both("Rule violations (mean)", (x) => x.violations)
    both("Periods moved (mean)", (x) => x.moved)
    both("Room-only changes (mean)", (x) => x.roomOnly)
    both("Weighted quality Q", (x) => x.quality, 4)
    add("Proven minimal", "-", `${rs.filter((r) => r.exact.proven).length}/${rs.length}`)
    add("Time ms (median)", String(median(rs.map((r) => r.greedy.ms))), String(median(rs.map((r) => r.exact.ms))))
  }
  const output = lines.join("\n") + "\n"
  console.log(output)
  const dir = resolve(process.cwd(), "experiments/results")
  mkdirSync(dir, { recursive: true })
  writeFileSync(resolve(dir, `repair-${DATA.key}.md`), output)
  writeFileSync(resolve(dir, `repair-${DATA.key}.json`), JSON.stringify(rows, null, 1))
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})

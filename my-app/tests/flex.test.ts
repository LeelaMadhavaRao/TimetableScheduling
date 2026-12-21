import assert from "node:assert/strict"
import { test } from "node:test"
import { buildSchedulingContext, evaluateHardConstraints } from "../supabase/functions/_shared/constraints.ts"
import { flexSeeds } from "../supabase/functions/_shared/flex-generator.ts"
import { expandGroup, groupProblem, placeLinked, sectionsTiedTo, type ClassGroup } from "../supabase/functions/_shared/linked.ts"
import { runOptimizeStage } from "../supabase/functions/_shared/pipeline.ts"
import { emptyOccupancy, slotKey, type CourseAssignment, type TimetableSlot } from "../supabase/functions/_shared/scheduling-types.ts"
import { calendarProblem, DEFAULT_WEEK, isDefaultWeek, parseWeek, type Week } from "../supabase/functions/_shared/week.ts"

/** Monday-Friday, 7 periods of an hour, tea after P2 (labs may run through), lunch after P4 */
const week: Week = {
  days: [7, 7, 7, 7, 6, 0, 0], lateYears: [], lateDays: [7, 7, 7, 7, 6, 0, 0],
  periods: ["08:30", "09:30", "10:45", "11:45", "13:30", "14:30", "15:30"].map((start) => ({ start, end: `${String(Number(start.slice(0, 2)) + 1).padStart(2, "0")}:${start.slice(3)}` })),
  breaks: [{ after: 2, name: "Tea", splits: false }, { after: 4, name: "Lunch", splits: true }],
  rules: { subjectPerDay: 1, teacherPerDay: 5, teacherInRow: 3, seats: 0.85, labPeriods: 2 },
}
const rooms = [
  ...Array.from({ length: 5 }, (_, i) => ({ id: `R${i}`, name: `R${i}`, capacity: i === 0 ? 130 : 65, roomType: "theory" as const })),
  ...Array.from({ length: 4 }, (_, i) => ({ id: `L${i}`, name: `L${i}`, capacity: i < 2 ? 65 : 32, roomType: "lab" as const })),
]
const sections = ["A", "B", "C"].map((id) => ({ id, name: id, yearLevel: 2, studentCount: 60 }))
const byId = new Map(sections.map((s) => [s.id, s]))
const courses: CourseAssignment[] = sections.flatMap((s, i) => [
  ...[0, 1, 2, 3].map((k) => ({
    sectionId: s.id, sectionName: s.name, subjectId: `M${k}`, subjectName: `M${k}`, subjectCode: `M${k}`, subjectType: "theory" as const,
    periodsPerWeek: 4, facultyId: `T${k}${i % 2}`, facultyCode: `T${k}${i % 2}`, studentCount: 60, yearLevel: 2,
  })),
  { sectionId: s.id, sectionName: s.name, subjectId: "LAB", subjectName: "LAB", subjectCode: "LAB", subjectType: "lab" as const, periodsPerWeek: 4, blockLength: 2, facultyId: "TL", facultyCode: "TL", studentCount: 60, yearLevel: 2 },
])
const groups: ClassGroup[] = [
  { id: "b", kind: "batches", name: "Physics and chemistry labs", sectionIds: ["A"], sessions: 0, length: 2, batches: 2, options: [{ subjectId: "PL", facultyId: "TP", roomType: "lab" }, { subjectId: "CL", facultyId: "TC", roomType: "lab" }] },
  { id: "c", kind: "combined", name: "Mentoring", sectionIds: ["B", "C"], sessions: 2, length: 1, batches: 0, options: [{ subjectId: "ME", facultyId: "TM", roomType: "theory" }] },
  { id: "d", kind: "combined", name: "Environmental science", sectionIds: ["A", "B"], sessions: 3, length: 1, batches: 0, options: [{ subjectId: "EVS", facultyId: "TE", roomType: "theory" }] },
]
const bare = { week, rooms, availability: [], occupancy: emptyOccupancy(), teacherPerDay: new Map(), avoid: new Map(), load: new Map() }

/** Checks the whole result from scratch, without the code that produced it */
function audit(slots: TimetableSlot[]) {
  const seen = new Map<string, string>()
  for (const s of slots) {
    assert.equal(calendarProblem(week, s.day, s.startPeriod, s.endPeriod, 2), null)
    const id = s.linkId ?? `${s.sectionId}${s.subjectId}`
    for (let p = s.startPeriod; p <= s.endPeriod; p++) {
      for (const who of [`s|${s.sectionId}`, `f|${s.facultyId}`, `r|${s.classroomId}`]) {
        const k = `${who}|${slotKey(s.day, p)}`
        assert.ok(!seen.has(k) || (s.linkId && seen.get(k) === s.linkId), `${k} used by ${seen.get(k)} and ${id}`)
        seen.set(k, id)
      }
    }
  }
}

test("own week, rules, batches and combined classes: complete and free of clashes", () => {
  const activities = groups.flatMap((g) => expandGroup(g, byId, 0.85))
  assert.equal(activities.length, 2 + 2 + 3)
  const linked = placeLinked(activities, bare)
  assert.deepEqual(linked.missing, [])
  const avoid = new Map([["T00", new Set([0, 1, 2, 3, 4].map((d) => slotKey(d, 1)))]])
  const ctx = buildSchedulingContext(courses, rooms, [], emptyOccupancy(), { week, fixed: linked.slots, avoid })
  const seeds = flexSeeds(ctx, 3, 1500)
  assert.deepEqual(seeds[0].missing, [])
  const result = runOptimizeStage("enhanced", seeds[0].slots, seeds.map((s) => s.slots), ctx, { populationSize: 10, generations: 10 })
  const hard = evaluateHardConstraints(result.finalSlots, ctx)
  assert.equal(hard.totalViolations, 0, JSON.stringify(hard))
  audit([...result.finalSlots, ...linked.slots])
  assert.ok(result.finalSlots.filter((s) => s.facultyId === "T00" && s.startPeriod === 1).length <= 2, "rather-not times are mostly respected")
  // Every batch takes every lab once
  const batches = linked.slots.filter((s) => s.linkId!.startsWith("b:")).map((s) => `${s.batch} ${s.subjectId}`).sort()
  assert.deepEqual(batches, ["Batch 1 CL", "Batch 1 PL", "Batch 2 CL", "Batch 2 PL"])
})

test("limits on a teacher's day are enforced", () => {
  const busy: CourseAssignment[] = ["A", "B", "C"].map((s) => ({ ...courses[0], sectionId: s, sectionName: s, subjectId: "X", facultyId: "T", periodsPerWeek: 5 }))
  const five = { ...week, days: [7, 7, 7, 7, 7, 0, 0], lateDays: [7, 7, 7, 7, 7, 0, 0] }
  const at = (perDay: number) => flexSeeds(buildSchedulingContext(busy, rooms, [], emptyOccupancy(), { week: { ...five, rules: { ...week.rules, teacherPerDay: perDay } } }), 1, 300)[0]
  assert.deepEqual(at(3).missing, [])
  assert.equal(at(2).missing.reduce((n, m) => n + m.periods, 0), 5)
})

test("an activity that cannot fit says why", () => {
  const [a] = expandGroup(groups[1], new Map(sections.map((s) => [s.id, { ...s, studentCount: 90 }])), 1)
  assert.equal(placeLinked([a], bare, 1, 2).missing[0].reason, "no free room is big enough")
})

test("groups are checked and tie classes together", () => {
  assert.equal(groupProblem(groups[0]), null)
  assert.match(groupProblem({ ...groups[0], options: groups[0].options.map((o) => ({ ...o, facultyId: "same" })) })!, /different teacher/)
  assert.match(groupProblem({ ...groups[2], sectionIds: ["A"] })!, /at least two classes/)
  assert.deepEqual(sectionsTiedTo(groups.slice(1, 2), ["B"]).sort(), ["B", "C"])
})

test("weeks are validated and the default is recognised", () => {
  assert.ok(isDefaultWeek(DEFAULT_WEEK))
  assert.ok(!isDefaultWeek(week))
  const ok = parseWeek(JSON.parse(JSON.stringify(week)))
  assert.deepEqual("week" in ok && ok.week, week)
  const bad = parseWeek({ ...week, periods: [{ start: "09:00", end: "10:00" }, { start: "09:30", end: "10:30" }] })
  assert.match("message" in bad ? bad.message : "", /starts before period 1 ends/)
  assert.match(calendarProblem(DEFAULT_WEEK, 5, 5, 5, 2)!, /Only year 1/)
  assert.match(calendarProblem(DEFAULT_WEEK, 0, 4, 5, 2)!, /lunch break/)
})

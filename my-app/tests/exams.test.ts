import assert from "node:assert/strict"
import { test } from "node:test"
import { buildPlan, moveOptions, readSetup, sittings, solveExams, type ExamData, type ExamSetup } from "../lib/exams.ts"

const setup: ExamSetup = {
  from: "2026-03-02", to: "2026-03-20", weekdays: [0, 1, 2, 3, 4, 5],
  sessions: [{ name: "Morning", start: "09:30", end: "12:30" }, { name: "Afternoon", start: "13:30", end: "16:30" }],
  sectionIds: ["A", "B", "C", "D"], roomIds: ["r1"], invigilatorIds: ["t0"], without: [], seats: 0.5, perRoom: 1, onePerDay: true,
}
const data: ExamData = {
  papers: [
    ...[0, 1, 2, 3, 4].map((i) => ({ key: `s:y2-${i}`, name: `Year 2 paper ${i}`, code: `Y2${i}`, sectionIds: ["A", "B"], subjectIds: [`y2-${i}`] })),
    ...[0, 1, 2, 3].map((i) => ({ key: `s:y3-${i}`, name: `Year 3 paper ${i}`, code: `Y3${i}`, sectionIds: ["C", "D"], subjectIds: [`y3-${i}`] })),
    { key: "s:y3-4", name: "Year 3 paper 4", code: "Y34", sectionIds: ["C", "D"], subjectIds: ["y3-4"] },
  ],
  sections: ["A", "B", "C", "D"].map((id) => ({ id, name: id, students: 60 })),
  rooms: Array.from({ length: 6 }, (_, i) => ({ id: `r${i}`, name: `R${i}`, capacity: i === 0 ? 100 : 60 })),
  teachers: Array.from({ length: 9 }, (_, i) => ({ id: `t${i}`, name: `T${i}`, subjectIds: i < 5 ? [`y2-${i}`] : [] })),
  closed: { "2026-03-04": "Holi" },
  busy: { r0: ["2026-03-02|0"], t8: ["2026-03-02|0", "2026-03-02|1"] },
}

test("every paper gets a date, a seat for everyone and an invigilator, and days are spread", () => {
  const { assign, missing } = solveExams(setup, data)
  assert.deepEqual(missing, [])
  const plan = buildPlan(setup, data, assign)
  assert.deepEqual(plan.problems, [])
  // Checked from scratch, not with the planner's own rules
  const perDay = new Map<string, number>()
  for (const s of plan.sittings) {
    assert.notEqual(s.date, "2026-03-04", "holiday")
    assert.notEqual(new Date(`${s.date}T00:00:00Z`).getUTCDay(), 0, "Sunday")
    const rooms = new Set(s.rooms.map((r) => r.id))
    assert.equal(rooms.size, s.rooms.length)
    const staff = s.rooms.flatMap((r) => r.invigilators.map((i) => i.id))
    assert.equal(staff.length, s.rooms.length)
    assert.equal(new Set(staff).size, staff.length, "nobody is in two rooms")
    for (const id of [...rooms, ...staff]) assert.ok(!data.busy[id]?.includes(`${s.date}|${s.session}`), `${id} is busy`)
    for (const r of s.rooms) assert.ok(r.seats.reduce((n, x) => n + x.count, 0) <= data.rooms.find((x) => x.id === r.id)!.capacity / 2)
    for (const key of s.papers) {
      const p = data.papers.find((x) => x.key === key)!
      assert.equal(s.rooms.flatMap((r) => r.seats).filter((x) => x.paper === key).reduce((n, x) => n + x.count, 0), 120)
      for (const id of p.sectionIds) perDay.set(`${id}|${s.date}`, (perDay.get(`${id}|${s.date}`) || 0) + 1)
    }
  }
  assert.ok([...perDay.values()].every((n) => n === 1))
  // Five papers in seventeen working days: nobody writes on two days in a row
  const a = data.papers.filter((p) => p.sectionIds.includes("A")).map((p) => assign[p.key].slice(0, 10)).sort()
  for (let i = 1; i < a.length; i++) assert.ok(Date.parse(a[i]) - Date.parse(a[i - 1]) >= 2 * 86_400_000, a.join(" "))
  const duties = plan.sittings.flatMap((s) => s.rooms.flatMap((r) => r.invigilators.map((i) => i.id)))
  const counts = data.teachers.map((t) => duties.filter((d) => d === t.id).length)
  assert.ok(Math.max(...counts) - Math.min(...counts) <= 2, `duties ${counts}`)
})

test("seats are numbered class by class and nobody is seated twice", () => {
  const plan = buildPlan(setup, data, { "s:y2-0": "2026-03-03|0" })
  const seats = plan.sittings[0].rooms.flatMap((r) => r.seats)
  for (const id of ["A", "B"]) {
    const mine = seats.filter((x) => x.sectionId === id)
    assert.equal(mine.reduce((n, x) => n + x.count, 0), 60)
    assert.equal(mine[0].first, "No. 1")
  }
})

test("what does not fit is named, with the reason", () => {
  const short = { ...setup, to: "2026-03-03" }
  const { assign, missing } = solveExams(short, data)
  assert.equal(Object.keys(assign).length, 4)
  assert.match(missing[0].reason, /not enough days/)
  assert.match(solveExams(setup, { ...data, rooms: data.rooms.slice(1, 3) }).missing[0].reason, /only 60 of 120 seats/)
  assert.equal(sittings(short, data.closed).length, 4)
  const clash = buildPlan(setup, data, { "s:y2-0": "2026-03-03|0", "s:y2-1": "2026-03-03|0" })
  assert.ok(clash.problems.some((p) => /same time/.test(p)))
  const options = moveOptions(setup, data, { "s:y2-0": "2026-03-03|0" }, "s:y2-1")
  assert.match(options.find((o) => o.at === "2026-03-03|1")!.problem!, /A has Year 2 paper 0 that day/)
  assert.equal(options.find((o) => o.at === "2026-03-05|0")!.problem, null)
})

test("exam setups are checked", () => {
  assert.ok("setup" in readSetup(setup))
  assert.match((readSetup({ ...setup, to: "2026-02-01" }) as { message: string }).message, /first and last/)
  assert.match((readSetup({ ...setup, sessions: [setup.sessions[1], setup.sessions[0]] }) as { message: string }).message, /overlap/)
  assert.match((readSetup({ ...setup, sectionIds: [] }) as { message: string }).message, /class/)
})

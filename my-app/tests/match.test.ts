import assert from "node:assert/strict"
import { test } from "node:test"
import { dateIn, matchQuestion, nameIn, needsExplaining, periodIn, seatsIn } from "../lib/assistant/match.ts"

// 2026-12-21 is a Monday
const known = { today: "2026-12-21", classes: ["CSE-A", "CSE-B", "TST-2A"], rooms: ["TST-HALL", "Lab 1"] }
const m = (q: string) => matchQuestion(q, known)

test("common questions are answered without the model", () => {
  assert.deepEqual(m("Which teacher has the most periods a week?"), { tool: "teacher_workload", input: {} })
  assert.deepEqual(m("Who is absent today?"), { tool: "day_report", input: { date: "2026-12-21" } })
  assert.deepEqual(m("who needs cover tomorrow"), { tool: "day_report", input: { date: "2026-12-22" } })
  assert.deepEqual(m("Who is on leave on Friday?"), { tool: "day_report", input: { date: "2026-12-25" } })
  assert.deepEqual(m("Which rooms are free on Thursday P6 with at least 60 seats?"), { tool: "find_free", input: { kind: "room", day: "Thursday", period: 6, seats: 60 } })
  assert.deepEqual(m("free labs wed period 3"), { tool: "find_free", input: { kind: "room", day: "Wednesday", period: 3, room_type: "lab" } })
  assert.deepEqual(m("Which teachers are free on Tue 2nd period?"), { tool: "find_free", input: { kind: "teacher", day: "Tuesday", period: 2 } })
  assert.deepEqual(m("Is TST-2A free on Tuesday afternoon?"), { tool: "get_timetable", input: { kind: "class", name: "TST-2A", day: "Tuesday" } })
  assert.deepEqual(m("timetable of cse a"), { tool: "get_timetable", input: { kind: "class", name: "CSE-A" } })
  assert.deepEqual(m("show the schedule of TST-HALL on monday"), { tool: "get_timetable", input: { kind: "room", name: "TST-HALL", day: "Monday" } })
  assert.deepEqual(m("Any clashes?"), { tool: "find_problems", input: {} })
  assert.deepEqual(m("give me an overview"), { tool: "overview", input: {} })
})

test("anything needing judgement, a change or the earlier answer goes to the model", () => {
  for (const q of [
    "Why is Data Structures hard to move to Saturday P5?",
    "Can Data Structures of TST-2A on Tuesday P4 move to Wednesday P5?",
    "Move Monday's first class of CSE-A to a better time",
    "Suggest a teacher who could cover Test Teacher 03 on Monday",
    "Mark Ravi as absent tomorrow",
    "and on Friday?",
    "Is it free then?",
    "What if Lab 1 is closed on Fridays?",
    "TST-2A కి మంగళవారం ఖాళీ ఉందా?",
    "hello",
    "Which rooms are free?",
    "Which day is the busiest for Test Teacher 02?",
  ]) assert.equal(m(q), null, q)
})

test("the parts of a question", () => {
  assert.equal(periodIn("on Wed P3"), 3)
  assert.equal(periodIn("in period 7"), 7)
  assert.equal(periodIn("the 4th period"), 4)
  assert.equal(periodIn("no time here"), null)
  assert.equal(seatsIn("a room for 70 students"), 70)
  assert.equal(seatsIn("at least 45"), 45)
  assert.equal(nameIn("is cse b busy", known.classes), "CSE-B")
  assert.equal(nameIn("is cse busy", known.classes), null)
  assert.equal(dateIn("on 2027-01-04", known.today), "2027-01-04")
  assert.equal(dateIn("on monday", known.today), "2026-12-21")
  assert.equal(dateIn("on sunday", known.today), "2026-12-27")
})

test("questions the app always lets the model explain", () => {
  for (const q of ["Why can't Data Structures move to Saturday P5?", "Compare the workload of T1 and T2", "Which day is the busiest for Test Teacher 02?", "Who teaches OOP Lab to TST-2A?", "TST-3A ka Friday ko kaunse period khaali hain?", "TST-3A ki Friday lo free periods enti?", "TST-2A కి మంగళవారం ఖాళీ ఉందా?"]) assert.equal(needsExplaining(q), true, q)
  for (const q of ["Show the timetable of TST-2B on Wednesday", "Mark Test Teacher 05 as absent on 2027-01-05", "Can Data Structures of TST-2A on Tuesday P4 move to Wednesday P5?", "Where else could Engineering Mathematics of TST-2A go?"]) assert.equal(needsExplaining(q), false, q)
})

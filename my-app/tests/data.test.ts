import assert from "node:assert/strict"
import { test } from "node:test"
import { buildCalendar } from "../lib/calendar.ts"
import { addDays, dayIndex, rankCovers, weekStart, type CoverClass } from "../lib/cover.ts"
import { parseDelimited, readRooms, readRows, readTeachers, readTeachingPlan, type CollegeData } from "../lib/import-plan.ts"

const college: CollegeData = {
  departmentId: "D",
  faculty: [{ id: "f1", code: "F101", name: "Dr. Anita Rao" }, { id: "f2", code: "F102", name: "Ravi Kumar" }],
  sections: [
    { id: "s1", name: "CSE-2A", year_level: 2, student_count: 60, department_id: "D" },
    { id: "s9", name: "ECE-2A", year_level: 2, student_count: 60, department_id: "E" },
  ],
  subjects: [
    { id: "u1", code: "CS201", name: "DS", subject_type: "theory", periods_per_week: 4, department_id: "D" },
    { id: "u2", code: "MA1", name: "Maths", subject_type: "theory", periods_per_week: 5, department_id: "X" },
  ],
  assignments: [{ section_id: "s1", subject_id: "u1", faculty_id: "f2" }],
}
const HEAD = "Class,Year,Students,Subject code,Subject,Type,Periods per week,Teacher"
const plan = (...lines: string[]) => {
  const { rows, issues } = readRows("plan", parseDelimited([HEAD, ...lines].join("\n")))
  assert.deepEqual(issues, [])
  return readTeachingPlan(rows, college)
}

test("CSV with quotes, and text copied from Excel", () => {
  assert.deepEqual(parseDelimited('a,"b, c","d ""e"""\r\n1,2,3'), [["a", "b, c", 'd "e"'], ["1", "2", "3"]])
  assert.deepEqual(parseDelimited("a\tb, c\n1\t2"), [["a", "b, c"], ["1", "2"]])
})

test("headers are found in any order, under a title row and by other names", () => {
  const r = readRows("rooms", [["Rooms 2026"], ["Capacity", "Room type", "Room no"], [60, "lab", "L1"], [null, null, null]])
  assert.deepEqual(r.rows.map((x) => [x.row, x.values.name, x.values.capacity]), [[3, "L1", "60"]])
  assert.match(readRows("rooms", [["Room", "Type"], ["a", "lab"]]).issues[0].text, /Missing column: Seats/)
})

test("one sheet gives classes, subjects and assignments", () => {
  const p = plan("CSE-2A,2,60,CS201,Data Structures,Theory,4,F101", "CSE-2B,II,62,CS201,Data Structures,theory,4,ravi kumar", "CSE-2B,2nd year,62,CS201L,DS Lab,Practical,3,Anita Rao")
  assert.deepEqual(p.issues, [])
  assert.deepEqual(p.sections.map((s) => [s.name, s.id, s.year, s.changed]), [["CSE-2A", "s1", 2, false], ["CSE-2B", undefined, 2, false]])
  assert.deepEqual(p.subjects.map((s) => [s.code, s.type, s.changed]), [["CS201", "theory", true], ["CS201L", "lab", false]])
  assert.deepEqual(p.assignments.map((a) => [a.section, a.code, a.teacherId, a.status]), [["CSE-2A", "CS201", "f1", "changed"], ["CSE-2B", "CS201", "f2", "new"], ["CSE-2B", "CS201L", "f1", "new"]])
})

test("mistakes are reported with their row", () => {
  const p = plan(
    "CSE-2A,7,60,CS201,DS,theory,4,F101", "CSE-2A,2,60,CS201,DS,theory,4,F999", "ECE-2A,2,60,CS201,DS,theory,4,F101",
    "CSE-2C,2,60,X1,X,theory,4,F101", "CSE-2C,2,61,X2,Y,theory,4,F101", "CSE-2C,2,60,X1,X,theory,4,F102",
  )
  assert.deepEqual(p.issues.map((i) => i.row), [2, 3, 4, 6, 7])
  assert.match(p.issues[1].text, /F999.*not in the college/)
})

test("a subject of another department is used as it is", () => {
  const p = plan("CSE-2A,2,60,MA1,Mathematics,theory,3,F101")
  assert.deepEqual([p.subjects[0].name, p.subjects[0].periods, p.subjects[0].changed], ["Maths", 5, false])
  assert.equal(p.warnings.length, 1)
})

test("a class with more periods than the week is rejected", () => {
  const p = plan(...Array.from({ length: 5 }, (_, i) => `CSE-2Z,2,60,Z${i},Z,theory,10,F101`))
  assert.match(p.issues[0].text, /50 periods; a week holds 44/)
})

test("teachers and rooms", () => {
  const rows = readRows("teachers", [["Code", "Name", "Dept", "Phone", "Email"], ["f1", "A", "cse", 9000000001, "A@x.in"], ["f2", "B", "zzz", "", ""], ["f3", "C", "", "", "a@x.in"]]).rows
  const t = readTeachers(rows, { departments: [{ id: "D", code: "CSE" }], codes: new Set(["F1"]), emails: new Map() })
  assert.deepEqual(t.teachers, [{ code: "F1", name: "A", departmentId: "D", phone: "9000000001", email: "a@x.in", exists: true }])
  assert.deepEqual(t.issues.map((i) => i.row), [3, 4])
  const r = readRooms(readRows("rooms", [["Room", "Seats", "Type"], ["a-1", 60, "Theory"], ["A-1", 60, "lab"]]).rows, new Map([["a-1", "A-1"]]))
  assert.deepEqual([r.rooms.length, r.rooms[0].exists, r.rooms[0].name, r.issues.length], [1, true, "A-1", 1])
})

test("cover ranking: subject, then class, then department; busy and absent teachers never appear", () => {
  const c = (facultyId: string, sectionId: string, startPeriod: number, day = 0): CoverClass => ({ facultyId, sectionId, subjectId: "u", classroomId: "r", day, startPeriod, endPeriod: startPeriod })
  const teacher = (id: string, departmentId = "D") => ({ id, name: id, code: id, departmentId })
  const out = rankCovers({
    cls: c("away", "S", 3), departmentId: "D",
    teachers: ["away", "expert", "knows", "dept", "busy", "covering", "unavailable"].map((x) => teacher(x)).concat(teacher("other", "E")),
    published: [c("away", "S", 3), c("knows", "S", 1), c("busy", "T", 3), c("dept", "T", 1)],
    subjectTeachers: new Map([["u", new Set(["away", "expert", "busy"])]]),
    availability: new Map([["unavailable", new Set(["0-1"])]]),
    taken: new Set(["covering|3"]), coversThisWeek: new Map(),
  })
  assert.deepEqual(out.map((s) => s.facultyId), ["expert", "knows", "dept", "other"])
})

test("dates", () => {
  assert.deepEqual([weekStart("2026-12-20"), weekStart("2026-12-21"), dayIndex("2026-12-20"), addDays("2026-12-31", 1)], ["2026-12-14", "2026-12-21", 6, "2027-01-01"])
})

test("calendar events use the right clock and fold long lines", () => {
  const ics = buildCalendar("Test", [{ id: "1", title: "DBMS, CSE-2A", location: "A-101", description: "x".repeat(200), day: 1, startPeriod: 5, endPeriod: 6 }], "2026-12-23")
  assert.match(ics, /DTSTART;TZID=Asia\/Kolkata:20261222T133000\r\n/)
  assert.match(ics, /DTEND;TZID=Asia\/Kolkata:20261222T150000\r\n/)
  assert.match(ics, /SUMMARY:DBMS\\, CSE-2A/)
  assert.ok(ics.split("\r\n").every((l) => l.length <= 75))
})

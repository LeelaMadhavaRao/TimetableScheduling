import assert from "node:assert/strict"
import { test } from "node:test"
import { Board, describeChanges, type EditorCourse, type EditorProblem, type EditorSlot } from "../lib/timetable-editor.ts"

const course = (section: string, subject: string, teacher: string, periods = 1, type: "theory" | "lab" = "theory", extra: Partial<EditorCourse> = {}): EditorCourse => ({
  key: `${section}|${subject}`, sectionId: section, sectionName: section, subjectId: subject, subjectName: subject, subjectCode: subject,
  type, periods, facultyId: teacher, students: 60, yearLevel: 2, teacherIds: [teacher], ...extra,
})
const problem = (courses: EditorCourse[], extra: Partial<EditorProblem> = {}): EditorProblem => ({
  courses,
  rooms: [
    { id: "R1", name: "R1", capacity: 60, roomType: "theory" },
    { id: "R2", name: "R2", capacity: 70, roomType: "theory" },
    { id: "L1", name: "L1", capacity: 60, roomType: "lab" },
  ],
  faculty: ["T1", "T2", "T3"].map((id) => ({ id, code: id, name: id })),
  availability: {}, busyFaculty: {}, busyRooms: {}, ...extra,
})
let n = 0
const slot = (c: EditorCourse, day: number, start: number, room = "R1", length = c.type === "lab" ? c.periods : 1): EditorSlot => ({
  id: `x${n++}`, course: c.key, facultyId: c.facultyId, roomId: room, day, start, length,
})
const snapshot = (b: Board) => JSON.stringify([...b.slots.values()].sort((x, y) => x.id.localeCompare(y.id)))

test("free cell keeps the room and moves nothing else", () => {
  const a = course("A", "M", "T1")
  const s = slot(a, 0, 1)
  const t = new Board(problem([a]), [s]).target(s, 1, 2)
  assert.equal(t.kind, "free")
  assert.deepEqual(t.slots, [{ ...s, day: 1, start: 2 }])
})

test("a taken room is replaced by one that fits", () => {
  const a = course("A", "M", "T1"), b = course("B", "N", "T2")
  const s = slot(a, 0, 1)
  const t = new Board(problem([a, b]), [s, slot(b, 1, 1)]).target(s, 1, 1)
  assert.equal(t.kind, "free")
  assert.equal(t.slots[0].roomId, "R2")
  assert.ok(t.notes.includes("Room changes to R2"))
})

test("swap exchanges two classes of one section", () => {
  const a = course("A", "M", "T1"), b = course("A", "N", "T2")
  const s = slot(a, 0, 1), o = slot(b, 2, 3)
  const t = new Board(problem([a, b]), [s, o]).target(s, 2, 3)
  assert.equal(t.kind, "swap")
  assert.deepEqual(t.slots.map((x) => [x.id, x.day, x.start]), [[s.id, 2, 3], [o.id, 0, 1]])
})

test("a lab swaps with the theory classes under it", () => {
  const lab = course("A", "L", "T1", 3, "lab"), m = course("A", "M", "T2"), k = course("A", "N", "T3")
  const s = slot(lab, 0, 1, "L1")
  const t = new Board(problem([lab, m, k]), [s, slot(m, 1, 1), slot(k, 1, 2)]).target(s, 1, 1)
  assert.equal(t.kind, "swap")
  assert.deepEqual(t.slots.slice(1).map((x) => [x.day, x.start]), [[0, 1], [0, 2]])
})

test("when a swap breaks a rule the other class is pushed to a free place", () => {
  const a = course("A", "M", "T1"), b = course("A", "N", "T2")
  const s = slot(a, 0, 1), o = slot(b, 0, 2)
  // T2 cannot teach at Mon P1, but can on Mon P3
  const t = new Board(problem([a, b], { availability: { T2: ["0-2", "0-3"] } }), [s, o]).target(s, 0, 2)
  assert.equal(t.kind, "shift")
  assert.deepEqual([t.slots[1].id, t.slots[1].day, t.slots[1].start], [o.id, 0, 3])
})

test("blocked cells say why", () => {
  const a = course("A", "M", "T1", 3), lab = course("A", "L", "T2", 3, "lab")
  const board = new Board(
    problem([a, lab], { availability: { T1: ["0-1", "0-2", "0-3", "1-1", "2-1", "5-6"] }, busyFaculty: { T1: { "1-1": "X (MECH-3A)" } } }),
    [slot(a, 0, 1), slot(a, 0, 2)],
  )
  const s = { ...slot(a, 0, 1), id: "tray", roomId: "" }
  assert.deepEqual(board.target(s, 0, 3).notes, ["A already has M twice that day"])
  assert.deepEqual(board.target(s, 1, 1).notes, ["T1 is teaching X (MECH-3A)"])
  assert.deepEqual(board.target(s, 3, 1).notes, ["T1 is not available at this time"])
  assert.deepEqual(board.target(s, 5, 6).notes, ["Saturday afternoon is for first-year classes only"])
  assert.deepEqual(board.target({ ...slot(lab, 0, 1), id: "t2" }, 1, 3).notes, ["Would run through the lunch break"])
  assert.equal(board.target(s, 2, 1).kind, "free")
})

test("locked classes neither move nor get moved", () => {
  const a = course("A", "M", "T1"), b = course("A", "N", "T2")
  const s = slot(a, 0, 1), o = { ...slot(b, 0, 2), locked: true }
  const board = new Board(problem([a, b]), [s, o])
  assert.equal(board.target(s, 0, 2).kind, "blocked")
  assert.equal(board.target(o, 3, 3).kind, "blocked")
})

test("looking at targets never changes the board, and every offer is legal", () => {
  let seed = 7
  const rnd = (k: number) => (seed = (seed * 48271) % 2147483647) % k
  const seen = new Set<string>()
  for (let round = 0; round < 40; round++) {
    const courses = ["A", "B"].flatMap((sec) => [course(sec, "M", "T1", 6), course(sec, "N", "T2", 5), course(sec, "L", "T3", 3, "lab"), course(sec, "O", "T3", 6)])
    const t2 = Array.from({ length: 48 }, (_, i) => `${Math.floor(i / 8)}-${(i % 8) + 1}`).filter(() => rnd(2) === 0)
    const p = problem(courses, { availability: { T2: t2 }, busyRooms: { R1: { "0-1": "Z" } } })
    const board = new Board(p, [])
    board.placeMissing(() => `r${round}-${n++}`, round % 2 === 0)
    assert.deepEqual(board.problems(), [])
    const before = snapshot(board)
    const all = [...board.slots.values()]
    const s = all[rnd(all.length)]
    for (const t of board.targets(s).values()) {
      seen.add(t.kind)
      if (t.kind === "blocked" || t.kind === "here") continue
      const copy = new Board(p, all)
      for (const x of t.slots) copy.remove(x.id)
      for (const x of t.slots) copy.add(x)
      assert.deepEqual(copy.problems(), [], `${t.kind} ${t.day}-${t.start}`)
      assert.equal(copy.slots.size, all.length)
    }
    assert.equal(snapshot(board), before)
  }
  assert.deepEqual([...seen].sort(), ["blocked", "free", "here", "shift", "swap"])
})

test("missing classes are placed, pushing others only when allowed", () => {
  const a = course("A", "M", "T1"), b = course("A", "N", "T2")
  // M only fits Mon P1, where N stands
  const strict = new Board(problem([a, b], { availability: { T1: ["0-1"] } }), [slot(b, 0, 1)])
  assert.deepEqual(strict.missing(), [{ course: a.key, length: 1, count: 1 }])
  assert.deepEqual(strict.placeMissing(() => "new1", false), { placed: 0, left: 1, moved: 0 })
  assert.deepEqual(strict.placeMissing(() => "new2", true), { placed: 1, left: 0, moved: 1 })
  assert.deepEqual(strict.problems(), [])
})

test("teacher choices list the periods that would clash", () => {
  const a = course("A", "M", "T1", 2, "theory", { teacherIds: ["T1", "T2"] }), b = course("B", "N", "T2")
  const board = new Board(problem([a, b]), [slot(a, 0, 1), slot(a, 1, 1), slot(b, 0, 1, "R2")])
  const t2 = board.teacherOptions(a.key).find((t) => t.id === "T2")!
  assert.deepEqual(t2.clashes.map((c) => c.text), ["Mon P1: T2 is teaching N (B)"])
})

test("changes read as sentences", () => {
  const a = course("A", "M", "T1")
  const s = slot(a, 0, 1)
  const board = new Board(problem([a]), [s])
  assert.deepEqual(describeChanges([s], [{ ...s, day: 1, start: 2, roomId: "R2" }], board), ["M · A: Mon P1 → Tue P2, R1 → R2"])
})

// Reads pasted or uploaded spreadsheets. One "teaching plan" sheet is enough to set up a
// department: its classes, subjects, teachers per subject and who teaches whom. Every row is
// checked before anything is written, and the same checks run again on the server.

import { crossesBreak, DEFAULT_WEEK, lastPeriod, openDays, type Week } from "../supabase/functions/_shared/week.ts"

/** Most periods in a row without running into a break */
function longestBlock(w: Week): number {
  let best = 1
  for (let a = 1; a <= w.periods.length; a++) for (let b = a; b <= w.periods.length && !crossesBreak(w, a, b); b++) best = Math.max(best, b - a + 1)
  return best
}

export type Cell = string | number | boolean | Date | null | undefined
export type ImportKind = "plan" | "teachers" | "rooms"

export interface RowIssue {
  /** Row number as shown in the spreadsheet (header = 1); 0 = the whole file */
  row: number
  text: string
}

interface Column {
  key: string
  label: string
  aliases: string[]
  required: boolean
  example: [string | number, string | number]
}

export const IMPORT_COLUMNS: Record<ImportKind, Column[]> = {
  plan: [
    { key: "section", label: "Class", aliases: ["section", "section name", "class name", "class section"], required: true, example: ["CSE-2A", "CSE-2A"] },
    { key: "year", label: "Year", aliases: ["year level", "yr"], required: true, example: [2, 2] },
    { key: "students", label: "Students", aliases: ["strength", "student count", "no of students", "class strength"], required: true, example: [60, 60] },
    { key: "code", label: "Subject code", aliases: ["code", "course code", "sub code"], required: true, example: ["CS201", "CS201L"] },
    { key: "subject", label: "Subject", aliases: ["subject name", "course", "course name", "course title"], required: true, example: ["Data Structures", "Data Structures Lab"] },
    { key: "type", label: "Type", aliases: ["subject type", "theory lab", "theory or lab"], required: true, example: ["theory", "lab"] },
    { key: "periods", label: "Periods per week", aliases: ["periods", "hours", "hours per week", "periods week"], required: true, example: [4, 3] },
    { key: "teacher", label: "Teacher", aliases: ["faculty", "teacher code", "faculty code", "teacher name", "faculty name"], required: true, example: ["F101", "F101"] },
  ],
  teachers: [
    { key: "code", label: "Code", aliases: ["teacher code", "faculty code", "employee id", "staff id"], required: true, example: ["F101", "F102"] },
    { key: "name", label: "Name", aliases: ["teacher name", "faculty name", "teacher", "faculty"], required: true, example: ["Anita Rao", "Ravi Kumar"] },
    { key: "department", label: "Department code", aliases: ["department", "dept", "dept code"], required: false, example: ["CSE", "CSE"] },
    { key: "phone", label: "Phone", aliases: ["mobile", "phone number", "mobile number"], required: false, example: ["9000000001", "9000000002"] },
    { key: "email", label: "Email", aliases: ["email id", "mail", "e mail"], required: false, example: ["anita@example.edu", "ravi@example.edu"] },
  ],
  rooms: [
    { key: "name", label: "Room", aliases: ["room name", "room no", "room number", "classroom", "name"], required: true, example: ["A-101", "CS Lab 1"] },
    { key: "capacity", label: "Seats", aliases: ["capacity", "size"], required: true, example: [60, 60] },
    { key: "type", label: "Type", aliases: ["room type"], required: true, example: ["theory", "lab"] },
    { key: "building", label: "Building", aliases: ["block"], required: false, example: ["A Block", "B Block"] },
    { key: "floor", label: "Floor", aliases: [], required: false, example: [1, 2] },
  ],
}

const normal = (x: Cell) =>
  String(x ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
const text = (x: Cell) => String(x ?? "").trim().replace(/\s+/g, " ")

/** Comma, semicolon or tab separated text (tabs are what Excel and Google Sheets put on the clipboard) */
export function parseDelimited(input: string): string[][] {
  const src = input.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n")
  const firstLine = src.split("\n", 1)[0]
  const sep = ["\t", ";", ","].map((c) => ({ c, n: firstLine.split(c).length })).sort((a, b) => b.n - a.n)[0].c
  const rows: string[][] = []
  let row: string[] = []
  let cell = ""
  let quoted = false
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') {
        cell += '"'
        i++
      } else if (ch === '"') quoted = false
      else cell += ch
    } else if (ch === '"' && cell === "") quoted = true
    else if (ch === sep) {
      row.push(cell)
      cell = ""
    } else if (ch === "\n") {
      rows.push([...row, cell])
      row = []
      cell = ""
    } else cell += ch
  }
  if (cell !== "" || row.length > 0) rows.push([...row, cell])
  return rows
}

export interface ImportRow {
  row: number
  values: Record<string, string>
}

/** Finds the header row, maps its columns by name in any order, and returns the filled rows */
export function readRows(kind: ImportKind, table: Cell[][]): { rows: ImportRow[]; issues: RowIssue[] } {
  const columns = IMPORT_COLUMNS[kind]
  const match = (header: Cell) => {
    const h = normal(header)
    return columns.find((c) => normal(c.label) === h) ?? columns.find((c) => c.aliases.includes(h))
  }
  let headerIndex = -1
  let best = 0
  table.slice(0, 10).forEach((r, i) => {
    const hits = new Set(r.map(match).filter(Boolean)).size
    if (hits > best) [headerIndex, best] = [i, hits]
  })
  if (headerIndex === -1 || best < 2) {
    return { rows: [], issues: [{ row: 1, text: `No header row found. The first row should read: ${columns.map((c) => c.label).join(", ")}` }] }
  }
  const at = new Map<string, number>()
  table[headerIndex].forEach((h, i) => {
    const c = match(h)
    if (c && !at.has(c.key)) at.set(c.key, i)
  })
  const absent = columns.filter((c) => c.required && !at.has(c.key))
  if (absent.length > 0) return { rows: [], issues: [{ row: headerIndex + 1, text: `Missing column${absent.length > 1 ? "s" : ""}: ${absent.map((c) => c.label).join(", ")}` }] }

  const rows: ImportRow[] = []
  const issues: RowIssue[] = []
  for (let i = headerIndex + 1; i < table.length; i++) {
    const values = Object.fromEntries(columns.map((c) => [c.key, text(table[i][at.get(c.key) ?? -1])]))
    if (Object.values(values).every((v) => v === "")) continue
    const blank = columns.filter((c) => c.required && values[c.key] === "")
    if (blank.length > 0) issues.push({ row: i + 1, text: `${blank.map((c) => c.label).join(", ")} ${blank.length > 1 ? "are" : "is"} empty` })
    else rows.push({ row: i + 1, values })
  }
  if (rows.length === 0 && issues.length === 0) issues.push({ row: headerIndex + 2, text: "There are no rows under the header" })
  return { rows, issues }
}

// --- checks -------------------------------------------------------------------

export function readType(value: string): "theory" | "lab" | null {
  const v = normal(value)
  if (["lab", "laboratory", "practical", "l", "p"].includes(v)) return "lab"
  if (["theory", "lecture", "t", "th", "classroom"].includes(v)) return "theory"
  return null
}

const whole = (v: string, min: number, max: number): number | null => {
  const n = Number(v)
  return v !== "" && Number.isInteger(n) && n >= min && n <= max ? n : null
}
const ROMAN: Record<string, string> = { i: "1", ii: "2", iii: "3", iv: "4" }

export interface CollegeData {
  departmentId: string
  faculty: { id: string; code: string; name: string }[]
  sections: { id: string; name: string; year_level: number; student_count: number; department_id: string | null }[]
  subjects: { id: string; code: string; name: string; subject_type: string; periods_per_week: number; department_id: string | null }[]
  assignments: { section_id: string; subject_id: string; faculty_id: string }[]
}

export interface PlanSection {
  name: string
  year: number
  students: number
  id?: string
  changed: boolean
}
export interface PlanSubject {
  code: string
  name: string
  type: "theory" | "lab"
  periods: number
  id?: string
  changed: boolean
}
export interface TeachingPlan {
  sections: PlanSection[]
  subjects: PlanSubject[]
  /** section name / subject code as in the lists above, teacher as an id */
  assignments: { section: string; code: string; teacherId: string; status: "new" | "changed" | "same" }[]
  issues: RowIssue[]
  /** Worth a look but not wrong */
  warnings: RowIssue[]
}

const key = (x: string) => x.toLowerCase()

export function readTeachingPlan(input: ImportRow[], college: CollegeData, week: Week = DEFAULT_WEEK): TeachingPlan {
  const longest = longestBlock(week)
  const issues: RowIssue[] = []
  const warnings: RowIssue[] = []
  const sections = new Map<string, PlanSection & { row: number }>()
  const subjects = new Map<string, PlanSubject & { row: number }>()
  const pairs = new Map<string, { section: string; code: string; teacherId: string; row: number }>()

  const byCode = new Map(college.faculty.map((f) => [key(f.code), f]))
  const byName = new Map<string, { id: string }[]>()
  const plain = (n: string) => normal(n).replace(/^(dr|prof|mr|mrs|ms|miss) /, "")
  for (const f of college.faculty) byName.set(plain(f.name), [...(byName.get(plain(f.name)) || []), f])
  const oldSection = new Map(college.sections.map((s) => [key(s.name), s]))
  const oldSubject = new Map(college.subjects.map((s) => [key(s.code), s]))

  for (const { row, values: v } of input) {
    const bad = (t: string) => issues.push({ row, text: t })
    const yearText = v.year.replace(/\s*year$/i, "").replace(/(st|nd|rd|th)$/i, "").trim()
    const year = whole(ROMAN[key(yearText)] ?? yearText, 1, 4)
    const students = whole(v.students, 1, 1000)
    const periods = whole(v.periods, 1, 12)
    const type = readType(v.type)
    if (!year) bad(`Year "${v.year}" should be 1 to 4`)
    if (!students) bad(`Students "${v.students}" should be a whole number`)
    if (!type) bad(`Type "${v.type}" should be theory or lab`)
    if (!periods) bad(`Periods "${v.periods}" should be 1 to 12`)
    const tooLong = type === "lab" && !!periods && periods > longest
    if (tooLong) bad(`A lab is one unbroken block of at most ${longest} periods`)
    if (v.section.length > 50) bad("Class name is longer than 50 characters")
    if (v.code.length > 20) bad("Subject code is longer than 20 characters")
    if (v.subject.length > 100) bad("Subject name is longer than 100 characters")

    const named = byName.get(plain(v.teacher)) || []
    const teacher = byCode.get(key(v.teacher)) ?? (named.length === 1 ? named[0] : undefined)
    if (!teacher) bad(named.length > 1 ? `Several teachers are called "${v.teacher}"; use the code` : `Teacher "${v.teacher}" is not in the college list`)
    if (!year || !students || !type || !periods || !teacher || tooLong) continue

    const existing = oldSection.get(key(v.section))
    if (existing && existing.department_id !== college.departmentId) {
      bad(`${v.section} belongs to another department`)
      continue
    }
    const sec = sections.get(key(v.section))
    if (!sec) {
      sections.set(key(v.section), {
        row, name: existing?.name ?? v.section, year, students, id: existing?.id,
        changed: !!existing && (existing.year_level !== year || existing.student_count !== students),
      })
    } else if (sec.year !== year || sec.students !== students) {
      bad(`${v.section} has a different year or number of students than in row ${sec.row}`)
      continue
    }

    const known = oldSubject.get(key(v.code))
    const shared = !!known && known.department_id !== college.departmentId
    const sub = subjects.get(key(v.code))
    if (!sub) {
      if (shared && (known.subject_type !== type || known.periods_per_week !== periods)) {
        warnings.push({ row, text: `${known.code} belongs to another department, so its ${known.periods_per_week} ${known.subject_type} periods are used` })
      }
      subjects.set(
        key(v.code),
        shared
          ? { row, code: known.code, name: known.name, type: known.subject_type as "theory" | "lab", periods: known.periods_per_week, id: known.id, changed: false }
          : {
              row, code: known?.code ?? v.code, name: v.subject, type, periods, id: known?.id,
              changed: !!known && (known.name !== v.subject || known.subject_type !== type || known.periods_per_week !== periods),
            },
      )
    } else if (!shared && (sub.type !== type || sub.periods !== periods)) {
      bad(`${v.code} has a different type or number of periods than in row ${sub.row}`)
      continue
    }

    const pair = `${key(v.section)}|${key(v.code)}`
    const before = pairs.get(pair)
    if (before && before.teacherId !== teacher.id) bad(`${v.section} and ${v.code} already have another teacher in row ${before.row}`)
    else if (!before) pairs.set(pair, { section: sections.get(key(v.section))!.name, code: subjects.get(key(v.code))!.code, teacherId: teacher.id, row })
  }

  const assigned = new Map(college.assignments.map((a) => [`${a.section_id}|${a.subject_id}`, a.faculty_id]))
  const assignments: TeachingPlan["assignments"] = [...pairs.values()].map(({ section, code, teacherId }) => {
    const old = assigned.get(`${sections.get(key(section))?.id}|${subjects.get(key(code))?.id}`)
    return { section, code, teacherId, status: old === undefined ? "new" : old === teacherId ? "same" : "changed" }
  })

  // Totals that can never fit, caught before anyone presses Generate
  const load = new Map<string, number>()
  const classLoad = new Map<string, number>()
  for (const a of assignments) {
    const n = subjects.get(key(a.code))!.periods
    load.set(a.teacherId, (load.get(a.teacherId) || 0) + n)
    classLoad.set(key(a.section), (classLoad.get(key(a.section)) || 0) + n)
  }
  for (const [name, n] of classLoad) {
    const s = sections.get(name)!
    const most = openDays(week).reduce((sum, d) => sum + lastPeriod(week, d, s.year), 0)
    if (n > most) issues.push({ row: s.row, text: `${s.name} has ${n} periods; a week holds ${most}` })
  }
  for (const [id, n] of load) {
    if (n > 24) warnings.push({ row: 0, text: `${college.faculty.find((f) => f.id === id)?.name} has ${n} periods a week in this file` })
  }
  return {
    sections: [...sections.values()].map(({ name, year, students, id, changed }) => ({ name, year, students, id, changed })),
    subjects: [...subjects.values()].map(({ code, name, type, periods, id, changed }) => ({ code, name, type, periods, id, changed })),
    assignments,
    issues: issues.sort((a, b) => a.row - b.row),
    warnings,
  }
}

export interface TeacherRow {
  code: string
  name: string
  departmentId: string | null
  phone: string | null
  email: string | null
  exists: boolean
}

export function readTeachers(
  input: ImportRow[],
  college: { departments: { id: string; code: string }[]; codes: Set<string>; emails: Map<string, string> },
): { teachers: TeacherRow[]; issues: RowIssue[] } {
  const issues: RowIssue[] = []
  const teachers = new Map<string, TeacherRow>()
  const mails = new Map<string, string>()
  const departments = new Map(college.departments.map((d) => [key(d.code), d.id]))
  for (const { row, values: v } of input) {
    // Teachers sign in with an upper-case code
    const code = v.code.toUpperCase()
    const problems: string[] = []
    if (teachers.has(code)) problems.push(`Code ${code} appears twice`)
    if (code.length > 20) problems.push("Code is longer than 20 characters")
    if (v.name.length > 100) problems.push("Name is longer than 100 characters")
    if (v.department && !departments.has(key(v.department))) problems.push(`Department "${v.department}" does not exist`)
    const phone = v.phone.replace(/[^\d+]/g, "")
    if (v.phone && (phone.length < 7 || phone.length > 20)) problems.push(`Phone "${v.phone}" does not look right`)
    const email = v.email.toLowerCase()
    if (email && (email.length > 100 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) problems.push(`Email "${v.email}" does not look right`)
    const owner = email ? (mails.get(email) ?? college.emails.get(email)) : undefined
    if (owner && owner !== code) problems.push(`Email ${email} is already used by ${owner}`)
    if (problems.length > 0) {
      problems.forEach((t) => issues.push({ row, text: t }))
      continue
    }
    if (email) mails.set(email, code)
    teachers.set(code, {
      code, name: v.name, departmentId: v.department ? departments.get(key(v.department))! : null,
      phone: phone || null, email: email || null, exists: college.codes.has(code),
    })
  }
  return { teachers: [...teachers.values()], issues }
}

export interface RoomRow {
  name: string
  capacity: number
  type: "theory" | "lab"
  building: string | null
  floor: number | null
  exists: boolean
}

/** `existing` maps lower-case room names to the stored spelling */
export function readRooms(input: ImportRow[], existing: Map<string, string>): { rooms: RoomRow[]; issues: RowIssue[] } {
  const issues: RowIssue[] = []
  const rooms = new Map<string, RoomRow>()
  for (const { row, values: v } of input) {
    const capacity = whole(v.capacity, 1, 2000)
    const type = readType(v.type)
    const floor = whole(v.floor, -5, 100)
    const problems: string[] = []
    if (rooms.has(key(v.name))) problems.push(`${v.name} appears twice`)
    if (!capacity) problems.push(`Seats "${v.capacity}" should be a whole number`)
    if (!type) problems.push(`Type "${v.type}" should be theory or lab`)
    if (v.floor !== "" && floor === null) problems.push(`Floor "${v.floor}" should be a whole number`)
    if (v.name.length > 50 || v.building.length > 50) problems.push("Room or building name is longer than 50 characters")
    if (problems.length > 0 || !capacity || !type) {
      problems.forEach((t) => issues.push({ row, text: t }))
      continue
    }
    rooms.set(key(v.name), { name: existing.get(key(v.name)) ?? v.name, capacity, type, building: v.building || null, floor, exists: existing.has(key(v.name)) })
  }
  return { rooms: [...rooms.values()], issues }
}

import { NextRequest, NextResponse } from "next/server"
import { readRooms, readRows, readTeachers, readTeachingPlan, type Cell, type ImportKind, type RowIssue } from "@/lib/import-plan"
import { getCurrentCollegeAdminId, getCurrentDepartmentAdmin, getServiceClient } from "@/lib/server"
import { loadWeek, selectAll } from "@/supabase/functions/_shared/supabase-context"

// Spreadsheet import. Without `apply` it only reports what would happen; with it, the same
// checks run again and the rows are written. Nothing is ever deleted, and importing the same
// sheet twice changes nothing the second time.

export const maxDuration = 60
const MAX_ROWS = 3000

const fail = (message: string, status: number, extra: object = {}) => NextResponse.json({ success: false, message, ...extra }, { status })
interface Preview {
  summary: { label: string; create: number; update: number; same: number }[]
  issues: RowIssue[]
  warnings: RowIssue[]
}
const check = (error: { message: string } | null) => {
  if (error) throw new Error(error.message)
}

export async function POST(request: NextRequest) {
  try {
    const { kind, table, apply } = (await request.json()) as { kind: ImportKind; table: Cell[][]; apply?: boolean }
    if (!["plan", "teachers", "rooms"].includes(kind) || !Array.isArray(table) || !table.every(Array.isArray)) return fail("Invalid file", 400)
    if (table.length > MAX_ROWS) return fail(`The sheet has more than ${MAX_ROWS} rows`, 400)

    const supabase = getServiceClient()
    const { rows, issues } = readRows(kind, table)
    const preview: Preview = { summary: [], issues, warnings: [] }
    let write: () => Promise<void>

    if (kind === "plan") {
      const admin = await getCurrentDepartmentAdmin()
      if (!admin) return fail("Only department administrators can import a teaching plan", 403)
      const scoped = (name: string, columns: string) => selectAll(() => supabase.from(name).select(columns).eq("college_id", admin.collegeId).order("id"))
      const [faculty, sections, subjects] = await Promise.all([
        scoped("faculty", "id, code, name"),
        scoped("sections", "id, name, year_level, student_count, department_id"),
        scoped("subjects", "id, code, name, subject_type, periods_per_week, department_id"),
      ])
      for (const r of [faculty, sections, subjects]) check(r.error)
      const ownSections = sections.data.filter((s) => s.department_id === admin.departmentId).map((s) => s.id)
      const assigned = ownSections.length > 0 ? await selectAll(() => supabase.from("section_subjects").select("id, section_id, subject_id, faculty_id").in("section_id", ownSections).order("id")) : { data: [], error: null }
      check(assigned.error)
      const plan = readTeachingPlan(rows, { departmentId: admin.departmentId, faculty: faculty.data, sections: sections.data, subjects: subjects.data, assignments: assigned.data }, await loadWeek(supabase, admin.collegeId))
      preview.issues = [...issues, ...plan.issues].sort((a, b) => a.row - b.row)
      preview.warnings = plan.warnings
      const count = (label: string, list: { id?: string; changed: boolean }[]) => ({
        label, create: list.filter((x) => !x.id).length, update: list.filter((x) => x.id && x.changed).length, same: list.filter((x) => x.id && !x.changed).length,
      })
      preview.summary = [
        count("Classes", plan.sections),
        count("Subjects", plan.subjects),
        { label: "Teaching assignments", create: plan.assignments.filter((a) => a.status === "new").length, update: plan.assignments.filter((a) => a.status === "changed").length, same: plan.assignments.filter((a) => a.status === "same").length },
      ]

      write = async () => {
        const audit = { college_id: admin.collegeId, department_id: admin.departmentId, created_by: admin.id }
        const sectionId = new Map(plan.sections.filter((s) => s.id).map((s) => [s.name, s.id!]))
        const subjectId = new Map(plan.subjects.filter((s) => s.id).map((s) => [s.code, s.id!]))
        const newSections = plan.sections.filter((s) => !s.id)
        if (newSections.length > 0) {
          const { data, error } = await supabase.from("sections").insert(newSections.map((s) => ({ name: s.name, year_level: s.year, student_count: s.students, ...audit }))).select("id, name")
          check(error)
          data!.forEach((s) => sectionId.set(s.name, s.id))
        }
        const newSubjects = plan.subjects.filter((s) => !s.id)
        if (newSubjects.length > 0) {
          const { data, error } = await supabase.from("subjects").insert(newSubjects.map((s) => ({ code: s.code, name: s.name, subject_type: s.type, periods_per_week: s.periods, ...audit }))).select("id, code")
          check(error)
          data!.forEach((s) => subjectId.set(s.code, s.id))
        }
        for (const s of plan.sections.filter((x) => x.id && x.changed)) check((await supabase.from("sections").update({ year_level: s.year, student_count: s.students }).eq("id", s.id!)).error)
        for (const s of plan.subjects.filter((x) => x.id && x.changed)) check((await supabase.from("subjects").update({ name: s.name, subject_type: s.type, periods_per_week: s.periods }).eq("id", s.id!)).error)
        const pairs = plan.assignments.map((a) => ({ section_id: sectionId.get(a.section)!, subject_id: subjectId.get(a.code)!, faculty_id: a.teacherId }))
        const teaches = [...new Map(pairs.map((p) => [`${p.subject_id}|${p.faculty_id}`, { subject_id: p.subject_id, faculty_id: p.faculty_id }])).values()]
        if (teaches.length > 0) check((await supabase.from("subject_faculty").upsert(teaches, { onConflict: "subject_id,faculty_id", ignoreDuplicates: true })).error)
        if (pairs.length > 0) check((await supabase.from("section_subjects").upsert(pairs, { onConflict: "section_id,subject_id" })).error)
      }
    } else {
      const collegeId = await getCurrentCollegeAdminId()
      if (!collegeId) return fail("Only the college administrator can import teachers and rooms", 403)
      if (kind === "teachers") {
        // Teacher codes and email addresses are unique across all colleges
        const codes = [...new Set(rows.map((r) => r.values.code.toUpperCase()))]
        const emails = [...new Set(rows.map((r) => r.values.email.toLowerCase()).filter(Boolean))]
        const [departments, byCode, byEmail] = await Promise.all([
          selectAll(() => supabase.from("departments").select("id, code").eq("college_id", collegeId).order("id")),
          readIn(supabase, "code", codes),
          readIn(supabase, "email", emails),
        ])
        check(departments.error)
        const mine = new Map(byCode.filter((f) => f.college_id === collegeId).map((f) => [f.code as string, f.id as string]))
        const foreign = new Set(byCode.filter((f) => f.college_id !== collegeId).map((f) => f.code as string))
        const result = readTeachers(rows, { departments: departments.data as { id: string; code: string }[], codes: new Set(mine.keys()), emails: new Map(byEmail.map((f) => [f.email!.toLowerCase(), f.code])) })
        const clashes = rows.filter((r) => foreign.has(r.values.code.toUpperCase())).map((r) => ({ row: r.row, text: `Code ${r.values.code.toUpperCase()} is used by another college. Add a prefix, for example your college's initials.` }))
        preview.issues = [...issues, ...result.issues, ...clashes].sort((a, b) => a.row - b.row)
        const existing = result.teachers.filter((t) => t.exists)
        preview.summary = [{ label: "Teachers", create: result.teachers.length - existing.length, update: existing.length, same: 0 }]
        const noPhone = result.teachers.filter((t) => !t.exists && !t.phone).length
        if (noPhone > 0) preview.warnings.push({ row: 0, text: `${noPhone} new teacher${noPhone === 1 ? " has" : "s have"} no phone number and cannot sign in until one is added` })

        write = async () => {
          const fresh = result.teachers.filter((t) => !t.exists)
          if (fresh.length > 0) {
            check((await supabase.from("faculty").insert(fresh.map((t) => ({ code: t.code, name: t.name, department_id: t.departmentId, phone: t.phone, email: t.email, college_id: collegeId, created_by: collegeId })))).error)
          }
          for (const t of existing) {
            // Empty cells leave the stored value alone
            const change = { name: t.name, ...(t.departmentId ? { department_id: t.departmentId } : {}), ...(t.phone ? { phone: t.phone } : {}), ...(t.email ? { email: t.email } : {}) }
            check((await supabase.from("faculty").update(change).eq("id", mine.get(t.code)!)).error)
          }
        }
      } else {
        const rooms = await selectAll(() => supabase.from("classrooms").select("id, name").eq("college_id", collegeId).order("id"))
        check(rooms.error)
        const ids = new Map(rooms.data.map((r) => [r.name as string, r.id as string]))
        const result = readRooms(rows, new Map(rooms.data.map((r) => [(r.name as string).toLowerCase(), r.name as string])))
        preview.issues = [...issues, ...result.issues].sort((a, b) => a.row - b.row)
        const existing = result.rooms.filter((r) => r.exists)
        preview.summary = [{ label: "Rooms", create: result.rooms.length - existing.length, update: existing.length, same: 0 }]
        write = async () => {
          const fresh = result.rooms.filter((r) => !r.exists)
          const values = (r: (typeof result.rooms)[number]) => ({ capacity: r.capacity, room_type: r.type, ...(r.building ? { building: r.building } : {}), ...(r.floor !== null ? { floor: r.floor } : {}) })
          if (fresh.length > 0) check((await supabase.from("classrooms").insert(fresh.map((r) => ({ name: r.name, capacity: r.capacity, room_type: r.type, building: r.building, floor: r.floor, college_id: collegeId, created_by: collegeId })))).error)
          for (const r of existing) check((await supabase.from("classrooms").update(values(r)).eq("id", ids.get(r.name)!)).error)
        }
      }
    }

    if (!apply) return NextResponse.json({ success: true, ...preview })
    if (preview.issues.length > 0) return fail("Fix the listed rows first. Nothing was imported.", 409, preview)
    try {
      await write()
    } catch (error) {
      console.error("Import write error:", error)
      return fail(`The import stopped part way: ${error instanceof Error ? error.message : "unknown error"}. It is safe to import the same file again.`, 500)
    }
    return NextResponse.json({ success: true, applied: true, ...preview })
  } catch (error) {
    console.error("Import error:", error)
    return fail("The file could not be checked", 500)
  }
}

interface FacultyKey {
  id: string
  code: string
  email: string | null
  college_id: string | null
}

async function readIn(supabase: ReturnType<typeof getServiceClient>, column: "code" | "email", values: string[]): Promise<FacultyKey[]> {
  const out: FacultyKey[] = []
  for (let i = 0; i < values.length; i += 100) {
    const { data, error } = await supabase.from("faculty").select("id, code, email, college_id").in(column, values.slice(i, i + 100))
    check(error)
    out.push(...(data as FacultyKey[]))
  }
  return out
}

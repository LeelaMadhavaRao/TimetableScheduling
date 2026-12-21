import { NextRequest, NextResponse } from "next/server"
import { SETUP_027 } from "@/lib/college-server"
import { buildPlan, moveOptions, readSetup, solveExams } from "@/lib/exams"
import { loadExamChoices, loadExamData, type ExamRow } from "@/lib/exams-server"
import { getCurrentDepartmentAdmin, getServiceClient, needsMigration } from "@/lib/server"

// Exam timetables of a department.
//   GET            the list and the classes, rooms and teachers to choose from
//   GET ?id=       one exam, with the places every paper could move to
//   POST plan      finds dates, rooms and invigilators (new, or again for an existing one)
//   POST move      puts one paper on another date; rooms and invigilators follow
//   POST publish   shows it on the shared link and to the invigilators, or hides it again

export const maxDuration = 60

const fail = (message: string, status: number) => NextResponse.json({ success: false, message }, { status })
const failure = (error: unknown) => {
  if (needsMigration(error as { code?: string; message: string })) return fail(SETUP_027, 503)
  console.error("Exams error:", error)
  return fail("The exam timetable could not be loaded or changed", 500)
}
const FIELDS = "id, name, setup, plan, is_published, updated_at"
type Db = ReturnType<typeof getServiceClient>
type Admin = NonNullable<Awaited<ReturnType<typeof getCurrentDepartmentAdmin>>>

async function find(db: Db, admin: Admin, id: unknown): Promise<ExamRow | null> {
  if (typeof id !== "string" || !id) return null
  const { data, error } = await db.from("exam_timetables").select(FIELDS).eq("id", id).eq("department_id", admin.departmentId).maybeSingle()
  if (error) throw error
  return data as ExamRow | null
}

async function detail(db: Db, admin: Admin, exam: ExamRow, data?: Awaited<ReturnType<typeof loadExamData>>) {
  const now = data ?? (await loadExamData(db, admin, exam.setup, exam.id))
  return NextResponse.json({ success: true, exam, options: Object.fromEntries(exam.plan.papers.map((p) => [p.key, moveOptions(exam.setup, now, exam.plan.assign, p.key)])) })
}

export async function GET(request: NextRequest) {
  try {
    const admin = await getCurrentDepartmentAdmin()
    if (!admin) return fail("Only department administrators can plan exams", 403)
    const db = getServiceClient()
    const id = request.nextUrl.searchParams.get("id")
    if (id) {
      const exam = await find(db, admin, id)
      return exam ? detail(db, admin, exam) : fail("This exam timetable was not found", 404)
    }
    const { data, error } = await db.from("exam_timetables").select("id, name, is_published, updated_at, setup->from, setup->to").eq("department_id", admin.departmentId).order("created_at", { ascending: false })
    if (error) throw error
    return NextResponse.json({ success: true, exams: data, choices: await loadExamChoices(db, admin) })
  } catch (error) {
    return failure(error)
  }
}

export async function POST(request: NextRequest) {
  try {
    const admin = await getCurrentDepartmentAdmin()
    if (!admin) return fail("Only department administrators can plan exams", 403)
    const db = getServiceClient()
    const body = await request.json()
    const old = await find(db, admin, body.id)
    if (body.id && !old) return fail("This exam timetable no longer exists", 404)
    const save = async (row: object) => {
      const query = old
        ? db.from("exam_timetables").update({ ...row, updated_at: new Date().toISOString() }).eq("id", old.id)
        : db.from("exam_timetables").insert({ ...row, college_id: admin.collegeId, department_id: admin.departmentId, created_by: admin.id })
      const { data, error } = await query.select(FIELDS).single()
      if (error) throw error
      return data as ExamRow
    }

    if (body.action === "plan") {
      const name = String(body.name ?? "").trim().slice(0, 100)
      if (!name) return fail("Give the exams a name", 400)
      const read = readSetup(body.setup)
      if ("message" in read) return fail(read.message, 400)
      const data = await loadExamData(db, admin, read.setup, old?.id ?? null)
      if (data.sections.length === 0 || data.rooms.length === 0 || data.teachers.length === 0) return fail("Choose classes, rooms and invigilators of your college", 400)
      if (data.papers.every((p) => read.setup.without.includes(p.key))) return fail("These classes have no theory subjects to examine", 400)
      const { assign, missing } = solveExams(read.setup, data)
      return detail(db, admin, await save({ name, setup: read.setup, plan: buildPlan(read.setup, data, assign, missing) }), data)
    }
    if (!old) return fail("Choose an exam timetable", 400)
    if (body.action === "move") {
      const data = await loadExamData(db, admin, old.setup, old.id)
      const target = moveOptions(old.setup, data, old.plan.assign, String(body.paper)).find((o) => o.at === body.at)
      if (!target) return fail("That date is not part of these exams", 400)
      // The menu shows the problem first; choosing it anyway is the department's decision and stays listed on the plan
      if (target.problem && body.anyway !== true) return fail(target.problem, 409)
      return detail(db, admin, await save({ plan: buildPlan(old.setup, data, { ...old.plan.assign, [body.paper]: target.at }) }), data)
    }
    if (body.action === "publish") return detail(db, admin, await save({ is_published: body.on === true }))
    return fail("Unknown action", 400)
  } catch (error) {
    return failure(error)
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const admin = await getCurrentDepartmentAdmin()
    if (!admin) return fail("Only department administrators can plan exams", 403)
    const { error } = await getServiceClient().from("exam_timetables").delete().eq("id", request.nextUrl.searchParams.get("id") || "").eq("department_id", admin.departmentId)
    if (error) throw error
    return NextResponse.json({ success: true })
  } catch (error) {
    return failure(error)
  }
}

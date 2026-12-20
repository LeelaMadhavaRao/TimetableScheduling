import { addDays, dayIndex, rankCovers, weekStart, type CoverClass, type CoverSuggestion } from "@/lib/cover"
import { getServiceClient, type CurrentDepartmentAdmin } from "@/lib/server"
import { selectAll } from "@/supabase/functions/_shared/supabase-context"

// One department's day: who is away, which classes need someone, and who could take them.
// Called after the session has been checked; uses the full-access client (see getServiceClient).

type Service = ReturnType<typeof getServiceClient>

export interface LeaveRow {
  id: string
  faculty_id: string
  from_date: string
  to_date: string
  start_period: number | null
  end_period: number | null
  reason: string | null
  status: "pending" | "approved" | "rejected"
}

export interface Leave {
  id: string
  facultyId: string
  teacher: string
  from: string
  to: string
  startPeriod: number | null
  endPeriod: number | null
  reason: string | null
}

export interface CoverNeed {
  /** "sectionId@startPeriod" */
  key: string
  sectionId: string
  sectionName: string
  subjectId: string
  subjectName: string
  subjectCode: string
  classroomId: string
  roomName: string
  startPeriod: number
  endPeriod: number
  absentId: string
  absentName: string
  cover: { id: string; facultyId: string; name: string; notified: boolean } | null
  suggestions: CoverSuggestion[]
}

export interface CoverDay {
  date: string
  /** 0 = Monday … 6 = Sunday */
  day: number
  away: Leave[]
  pending: Leave[]
  needs: CoverNeed[]
}

const SUGGESTIONS = 8

export async function loadCoverDay(db: Service, admin: CurrentDepartmentAdmin, date: string): Promise<CoverDay> {
  const day = dayIndex(date)
  const monday = weekStart(date)
  const [faculty, approved, pending, committed, covers, sections, rooms] = await Promise.all([
    selectAll(() => db.from("faculty").select("id, name, code, department_id, is_active").eq("college_id", admin.collegeId).order("id")),
    selectAll(() => db.from("faculty_leaves").select("*").eq("college_id", admin.collegeId).eq("status", "approved").lte("from_date", date).gte("to_date", date).order("id")),
    selectAll(() => db.from("faculty_leaves").select("*").eq("college_id", admin.collegeId).eq("status", "pending").gte("to_date", date).order("id")),
    selectAll(() => db.from("committed_timetable").select("*").eq("college_id", admin.collegeId).eq("day_of_week", day).order("id")),
    selectAll(() => db.from("cover_assignments").select("*").eq("college_id", admin.collegeId).gte("cover_date", monday).lte("cover_date", addDays(monday, 6)).order("id")),
    selectAll(() => db.from("sections").select("id, name").eq("department_id", admin.departmentId).order("id")),
    selectAll(() => db.from("classrooms").select("id, name").eq("college_id", admin.collegeId).order("id")),
  ])
  for (const r of [faculty, approved, pending, committed, covers, sections, rooms]) if (r.error) throw r.error

  const teacher = new Map(faculty.data.map((f) => [f.id as string, f]))
  const sectionName = new Map(sections.data.map((s) => [s.id as string, s.name as string]))
  const roomName = new Map(rooms.data.map((r) => [r.id as string, r.name as string]))
  const asLeave = (l: LeaveRow): Leave => ({
    id: l.id, facultyId: l.faculty_id, teacher: teacher.get(l.faculty_id)?.name ?? "Unknown", from: l.from_date, to: l.to_date,
    startPeriod: l.start_period, endPeriod: l.end_period, reason: l.reason,
  })

  const taken = new Set<string>()
  const absent = new Set<string>()
  for (const l of approved.data as LeaveRow[]) {
    for (let p = l.start_period ?? 1; p <= (l.end_period ?? 8); p++) {
      absent.add(`${l.faculty_id}|${p}`)
      taken.add(`${l.faculty_id}|${p}`)
    }
  }
  const coversThisWeek = new Map<string, number>()
  for (const c of covers.data) {
    coversThisWeek.set(c.cover_faculty_id, (coversThisWeek.get(c.cover_faculty_id) || 0) + 1)
    if (c.cover_date === date) for (let p = c.start_period; p <= c.end_period; p++) taken.add(`${c.cover_faculty_id}|${p}`)
  }

  const published: CoverClass[] = committed.data.map((c) => ({
    sectionId: c.section_id, subjectId: c.subject_id, facultyId: c.faculty_id, classroomId: c.classroom_id, day: c.day_of_week, startPeriod: c.start_period, endPeriod: c.end_period,
  }))
  const own = published
    .filter((c) => sectionName.has(c.sectionId))
    .filter((c) => Array.from({ length: c.endPeriod - c.startPeriod + 1 }, (_, i) => c.startPeriod + i).some((p) => absent.has(`${c.facultyId}|${p}`)))
    .sort((a, b) => a.startPeriod - b.startPeriod || sectionName.get(a.sectionId)!.localeCompare(sectionName.get(b.sectionId)!))

  const subjectIds = [...new Set(own.map((c) => c.subjectId))]
  const [subjects, mapping, availability] =
    subjectIds.length === 0
      ? [[], [], []]
      : await Promise.all(
          [
            selectAll(() => db.from("subjects").select("id, name, code").in("id", subjectIds).order("id")),
            selectAll(() => db.from("subject_faculty").select("id, subject_id, faculty_id").in("subject_id", subjectIds).order("id")),
            selectAll(() => db.from("faculty_availability").select("id, faculty_id, day_of_week, start_period, end_period, faculty!inner(college_id)").eq("faculty.college_id", admin.collegeId).order("id")),
          ].map(async (q) => {
            const r = await q
            if (r.error) throw r.error
            return r.data
          }),
        )
  const subject = new Map(subjects.map((s) => [s.id as string, s]))
  const subjectTeachers = new Map<string, Set<string>>()
  for (const m of mapping) subjectTeachers.set(m.subject_id, (subjectTeachers.get(m.subject_id) || new Set()).add(m.faculty_id))
  const available = new Map<string, Set<string>>()
  for (const a of availability) {
    const set = available.get(a.faculty_id) || new Set<string>()
    for (let p = a.start_period; p <= a.end_period; p++) set.add(`${a.day_of_week}-${p}`)
    available.set(a.faculty_id, set)
  }
  const teachers = faculty.data.filter((f) => f.is_active !== false).map((f) => ({ id: f.id, name: f.name, code: f.code, departmentId: f.department_id }))
  const today = covers.data.filter((c) => c.cover_date === date)

  const needs = own.map((c): CoverNeed => {
    const cover = today.find((x) => x.section_id === c.sectionId && x.start_period === c.startPeriod)
    return {
      key: `${c.sectionId}@${c.startPeriod}`, sectionId: c.sectionId, sectionName: sectionName.get(c.sectionId)!,
      subjectId: c.subjectId, subjectName: subject.get(c.subjectId)?.name ?? "", subjectCode: subject.get(c.subjectId)?.code ?? "",
      classroomId: c.classroomId, roomName: roomName.get(c.classroomId) ?? "", startPeriod: c.startPeriod, endPeriod: c.endPeriod,
      absentId: c.facultyId, absentName: teacher.get(c.facultyId)?.name ?? "",
      cover: cover ? { id: cover.id, facultyId: cover.cover_faculty_id, name: teacher.get(cover.cover_faculty_id)?.name ?? "", notified: !!cover.notified_at } : null,
      suggestions: cover ? [] : rankCovers({ cls: c, departmentId: admin.departmentId, teachers, published, subjectTeachers, availability: available, taken, coversThisWeek }).slice(0, SUGGESTIONS),
    }
  })

  // Show the department its own teachers, plus anyone whose absence leaves one of its classes open
  const involved = new Set(own.map((c) => c.facultyId))
  const mine = (id: string) => teacher.get(id)?.department_id === admin.departmentId
  return {
    date,
    day,
    away: (approved.data as LeaveRow[]).filter((l) => mine(l.faculty_id) || involved.has(l.faculty_id)).map(asLeave),
    pending: (pending.data as LeaveRow[]).filter((l) => mine(l.faculty_id)).map(asLeave).sort((a, b) => a.from.localeCompare(b.from)),
    needs,
  }
}

export async function assignCover(db: Service, admin: CurrentDepartmentAdmin, date: string, need: CoverNeed, facultyId: string): Promise<string | null> {
  const { error } = await db.from("cover_assignments").insert({
    college_id: admin.collegeId, department_id: admin.departmentId, cover_date: date, section_id: need.sectionId, subject_id: need.subjectId,
    classroom_id: need.classroomId, start_period: need.startPeriod, end_period: need.endPeriod, absent_faculty_id: need.absentId, cover_faculty_id: facultyId, created_by: admin.id,
  })
  if (!error) return null
  return error.code === "23505" ? "That class or teacher was assigned by someone else a moment ago. Reload the day." : error.message
}

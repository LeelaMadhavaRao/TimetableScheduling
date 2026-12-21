// Database access shared by the edge functions: session -> department admin, loading a
// department's scheduling problem, and the college-wide occupancy of published timetables.

import {
  buildOccupancy,
  ClassroomOption,
  CourseAssignment,
  DayOfWeek,
  FacultyAvailabilitySlot,
  Occupancy,
  Period,
  TimetableSlot,
} from "./scheduling-types.ts"
import { corsHeaders } from "./cors.ts"
import { computeRoomCaps } from "./capacity.ts"
import type { ContextOptions } from "./constraints.ts"
import { Activity, ClassGroup, expandGroup, GroupOption, sectionsTiedTo } from "./linked.ts"
import { Week, weekOrDefault } from "./week.ts"

// deno-lint-ignore no-explicit-any
type Supabase = any

export interface DepartmentAdminSession {
  id: string
  name: string
  departmentId: string
  collegeId: string
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  })
}

/** Validates the caller's session token server-side (the token never grants more than its role) */
export async function resolveDepartmentAdmin(supabase: Supabase, sessionToken: unknown): Promise<DepartmentAdminSession | null> {
  if (typeof sessionToken !== "string" || sessionToken.length < 16) return null
  const { data: session } = await supabase
    .from("user_sessions")
    .select("user_id, user_type, expires_at")
    .eq("session_token", sessionToken)
    .eq("user_type", "department_admin")
    .gt("expires_at", new Date().toISOString())
    .maybeSingle()
  if (!session) return null

  const { data: admin } = await supabase
    .from("department_admins")
    .select("id, name, department_id, college_id, is_active")
    .eq("id", session.user_id)
    .maybeSingle()
  if (!admin || !admin.is_active) return null
  return { id: admin.id, name: admin.name, departmentId: admin.department_id, collegeId: admin.college_id }
}

const PAGE = 1000

/**
 * Reads every row of a query. PostgREST caps responses at 1000 rows by default, and a
 * fully published college easily has more committed slots than that - a truncated read
 * would silently drop occupancy and allow double bookings.
 */
// deno-lint-ignore no-explicit-any
export async function selectAll(build: () => any): Promise<{ data: any[]; error: { message: string } | null }> {
  // deno-lint-ignore no-explicit-any
  const rows: any[] = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await build().range(from, from + PAGE - 1)
    if (error) return { data: rows, error }
    rows.push(...(data || []))
    if (!data || data.length < PAGE) return { data: rows, error: null }
  }
}

/** True when a query failed only because scripts/027 has not been run yet */
export const notMigrated = (error: { code?: string; message: string } | null | undefined): boolean =>
  !!error && (["42P01", "42703", "PGRST205", "PGRST204"].includes(error.code || "") || /schema cache|does not exist/i.test(error.message))

/** The college's own timings and rules, or the original ones */
export async function loadWeek(supabase: Supabase, collegeId: string): Promise<Week> {
  const { data, error } = await supabase.from("college_settings").select("week").eq("college_id", collegeId).maybeSingle()
  if (error && !notMigrated(error)) throw new Error(`Database error (college_settings): ${error.message}`)
  return weekOrDefault(data?.week)
}

// deno-lint-ignore no-explicit-any
export const toGroup = (row: any): ClassGroup => ({
  id: row.id, kind: row.kind, name: row.name, sectionIds: row.section_ids || [], sessions: row.sessions, length: row.length, batches: row.batches,
  options: (row.options || []) as GroupOption[],
})

/** Lab batches and combined classes of a department */
export async function loadGroups(supabase: Supabase, departmentId: string): Promise<ClassGroup[]> {
  const { data, error } = await selectAll(() => supabase.from("class_groups").select("*").eq("department_id", departmentId).order("id"))
  if (error && !notMigrated(error)) throw new Error(`Database error (class_groups): ${error.message}`)
  return error ? [] : data.map(toGroup)
}

/** Daily limits and "rather not" times of teachers, as the scheduling context wants them */
// deno-lint-ignore no-explicit-any
export function teacherWishes(faculty: any[]): { teacherPerDay: Map<string, number>; avoid: Map<string, Set<string>> } {
  const teacherPerDay = new Map<string, number>()
  const avoid = new Map<string, Set<string>>()
  for (const f of faculty) {
    if (f.max_per_day) teacherPerDay.set(f.id, f.max_per_day)
    if (Array.isArray(f.avoid_slots) && f.avoid_slots.length > 0) avoid.set(f.id, new Set(f.avoid_slots.filter((k: unknown) => typeof k === "string")))
  }
  return { teacherPerDay, avoid }
}

export interface DepartmentProblem {
  courses: CourseAssignment[]
  rooms: ClassroomOption[]
  availability: FacultyAvailabilitySlot[]
  occupancy: Occupancy
  committedSlotCount: number
  /** Demand of the college's other unscheduled sections (drives the room reservation) */
  remaining: { theoryPeriods: number; labBlocks: number }
  week: Week
  /** Sessions of the linked classes of these sections */
  activities: Activity[]
  groups: ClassGroup[]
  options: ContextOptions & { week: Week }
  /** Sections that must be chosen too because they share a linked class */
  alsoNeeded: string[]
}

/**
 * Courses of the selected sections, the college's classrooms, declared faculty availability,
 * and the occupancy created by every published timetable in the college EXCEPT the selected
 * sections themselves (those are being regenerated).
 */
export async function loadDepartmentProblem(supabase: Supabase, collegeId: string, sectionIds: string[]): Promise<DepartmentProblem> {
  const week = await loadWeek(supabase, collegeId)
  const [sectionSubjects, classrooms, committed, collegeCurriculum, sectionRows] = await Promise.all([
    selectAll(() => supabase.from("section_subjects").select("*, sections(*), subjects(*), faculty(*)").in("section_id", sectionIds).order("id")),
    selectAll(() => supabase.from("classrooms").select("*").eq("college_id", collegeId).order("id")),
    selectAll(() =>
      supabase
        .from("committed_timetable")
        .select("id, faculty_id, classroom_id, section_id, day_of_week, start_period, end_period")
        .eq("college_id", collegeId)
        .order("id"),
    ),
    // Every section's curriculum in the college: sizes the room reservation for sections
    // that are neither part of this run nor published yet
    selectAll(() =>
      supabase
        .from("section_subjects")
        .select("id, section_id, subject_id, subjects(subject_type, periods_per_week), sections!inner(college_id)")
        .eq("sections.college_id", collegeId)
        .order("id"),
    ),
    selectAll(() => supabase.from("sections").select("id, name, year_level, student_count, department_id").eq("college_id", collegeId).order("id")),
  ])
  if (sectionSubjects.error) throw new Error(`Database error (section_subjects): ${sectionSubjects.error.message}`)
  if (classrooms.error) throw new Error(`Database error (classrooms): ${classrooms.error.message}`)
  if (committed.error) throw new Error(`Database error (committed_timetable): ${committed.error.message}`)

  // Linked classes of these sections replace the ordinary assignment of the same subject
  const departments = [...new Set(sectionRows.data.filter((s) => sectionIds.includes(s.id)).map((s) => s.department_id).filter(Boolean))]
  const allGroups = (await Promise.all(departments.map((d) => loadGroups(supabase, d as string)))).flat()
  const groups = allGroups.filter((g) => g.sectionIds.some((id) => sectionIds.includes(id)))
  const alsoNeeded = sectionsTiedTo(allGroups, sectionIds).filter((id) => !sectionIds.includes(id))
  const sections = new Map(sectionRows.data.map((s) => [s.id as string, { id: s.id, name: s.name, yearLevel: s.year_level, studentCount: s.student_count }]))
  const activities = groups.flatMap((g) => expandGroup(g, sections, week.rules.seats))
  const inGroup = new Set(activities.flatMap((a) => a.parts.flatMap((p) => p.sectionIds.map((id) => `${id}|${p.subjectId}`))))

  // deno-lint-ignore no-explicit-any
  const courses: CourseAssignment[] = (sectionSubjects.data || []).filter((ss: any) => !inGroup.has(`${ss.section_id}|${ss.subject_id}`)).map((ss: any) => ({
    sectionId: ss.section_id,
    sectionName: ss.sections.name,
    subjectId: ss.subject_id,
    subjectName: ss.subjects.name,
    subjectCode: ss.subjects.code,
    subjectType: ss.subjects.subject_type,
    periodsPerWeek: ss.subjects.periods_per_week,
    facultyId: ss.faculty_id,
    facultyCode: ss.faculty.code,
    studentCount: ss.sections.student_count,
    yearLevel: ss.sections.year_level,
    ...(ss.subjects.block_length ? { blockLength: ss.subjects.block_length } : {}),
  }))

  // deno-lint-ignore no-explicit-any
  const rooms: ClassroomOption[] = (classrooms.data || []).map((c: any) => ({
    id: c.id,
    name: c.name,
    capacity: c.capacity,
    roomType: c.room_type,
  }))

  const facultyIds = [...new Set([...courses.map((c) => c.facultyId), ...activities.flatMap((a) => a.parts.map((p) => p.facultyId))])]
  let wishes = teacherWishes([])
  let availability: FacultyAvailabilitySlot[] = []
  if (facultyIds.length > 0) {
    const { data, error } = await selectAll(() => supabase.from("faculty_availability").select("*").in("faculty_id", facultyIds).order("id"))
    if (error) throw new Error(`Database error (faculty_availability): ${error.message}`)
    // deno-lint-ignore no-explicit-any
    availability = (data || []).map((a: any) => ({
      facultyId: a.faculty_id,
      dayOfWeek: a.day_of_week,
      startPeriod: a.start_period,
      endPeriod: a.end_period,
    }))
    const own = await selectAll(() => supabase.from("faculty").select("*").in("id", facultyIds).order("id"))
    if (own.error) throw new Error(`Database error (faculty): ${own.error.message}`)
    wishes = teacherWishes(own.data)
  }

  const selected = new Set(sectionIds)
  // deno-lint-ignore no-explicit-any
  const otherRows = (committed.data || []).filter((row: any) => !selected.has(row.section_id))

  const occupancy = buildOccupancy(otherRows)
  const scheduled = new Set<string>([...selected, ...otherRows.map((row: { section_id: string }) => row.section_id)])
  const remaining = { theoryPeriods: 0, labBlocks: 0 }
  // deno-lint-ignore no-explicit-any
  for (const row of (collegeCurriculum.data || []) as any[]) {
    if (scheduled.has(row.section_id) || !row.subjects) continue
    if (row.subjects.subject_type === "lab") remaining.labBlocks++
    else remaining.theoryPeriods += row.subjects.periods_per_week
  }
  occupancy.roomCaps = computeRoomCaps(rooms, occupancy, remaining, week)

  return {
    courses,
    rooms,
    availability,
    occupancy,
    committedSlotCount: otherRows.length,
    remaining,
    week,
    activities,
    groups,
    options: { week, ...wishes },
    alsoNeeded,
  }
}

export function toSlotRows(jobId: string, slots: TimetableSlot[], createdBy: string, fitness?: number) {
  return slots.map((slot) => ({
    job_id: jobId,
    section_id: slot.sectionId,
    subject_id: slot.subjectId,
    faculty_id: slot.facultyId,
    classroom_id: slot.classroomId,
    day_of_week: slot.day,
    start_period: slot.startPeriod,
    end_period: slot.endPeriod,
    created_by: createdBy,
    // Only linked classes carry these, so ordinary timetables also save before scripts/027
    ...(slot.linkId ? { link_id: slot.linkId, batch: slot.batch ?? null } : {}),
    ...(fitness !== undefined ? { fitness_score: Number(fitness.toFixed(4)) } : {}),
  }))
}

// deno-lint-ignore no-explicit-any
export function fromSlotRows(rows: any[]): TimetableSlot[] {
  return rows.map((row) => ({
    sectionId: row.section_id,
    subjectId: row.subject_id,
    facultyId: row.faculty_id,
    classroomId: row.classroom_id,
    day: row.day_of_week as DayOfWeek,
    startPeriod: row.start_period as Period,
    endPeriod: row.end_period as Period,
    ...(row.link_id ? { linkId: row.link_id, batch: row.batch ?? null } : {}),
  }))
}

/** Compact JSON encoding for seed populations / Pareto fronts stored on the job row */
export type PackedSlot = [string, string, string, string, number, number, number, (string | null)?, (string | null)?]

export function packSlots(slots: TimetableSlot[]): PackedSlot[] {
  return slots.map((s) => [s.sectionId, s.subjectId, s.facultyId, s.classroomId, s.day, s.startPeriod, s.endPeriod, ...((s.linkId ? [s.linkId, s.batch ?? null] : []) as [])])
}

export function unpackSlots(packed: PackedSlot[]): TimetableSlot[] {
  return packed.map(([sectionId, subjectId, facultyId, classroomId, day, start, end, linkId, batch]) => ({
    sectionId,
    subjectId,
    facultyId,
    classroomId,
    day: day as DayOfWeek,
    startPeriod: start as Period,
    endPeriod: end as Period,
    ...(linkId ? { linkId, batch: batch ?? null } : {}),
  }))
}

export function sectionKeyOf(sectionIds: string[]): string {
  return [...sectionIds].sort().join(",")
}

import type { getServiceClient, CurrentDepartmentAdmin } from "@/lib/server"
import type { EditorCourse, EditorProblem, EditorSlot } from "@/lib/timetable-editor"
import { buildSchedulingContext } from "@/supabase/functions/_shared/constraints"
import { summarizeTimetable } from "@/supabase/functions/_shared/metrics"
import { buildOccupancy, slotKey, type CourseAssignment, type DayOfWeek, type Period, type TimetableSlot } from "@/supabase/functions/_shared/scheduling-types"
import { selectAll, type PackedSlot } from "@/supabase/functions/_shared/supabase-context"

type Supabase = ReturnType<typeof getServiceClient>

/** What the editor keeps on metrics.editor of a hand-edited draft */
export interface EditorMeta {
  /** Goes up with every save, so two open tabs cannot overwrite each other */
  rev: number
  /** "courseKey@day-start" of classes locked in place */
  locks: string[]
  /** Teacher of each course as the editor left it; later changes to the section do not alter the draft */
  teachers: Record<string, string>
  sourceJobId: string
}

export interface SlotRow {
  id?: string
  section_id: string
  subject_id: string
  faculty_id: string
  classroom_id: string
  day_of_week: number
  start_period: number
  end_period: number
}

export interface EditorJob {
  id: string
  section_ids: string[]
  status: string
  is_published: boolean
  published_at: string | null
  algorithm_mode: string
  metrics: { editor?: EditorMeta } & Record<string, unknown>
}

export const lockKey = (s: { course: string; day: number; start: number }) => `${s.course}@${s.day}-${s.start}`

export async function getEditableJob(supabase: Supabase, admin: Pick<CurrentDepartmentAdmin, "departmentId">, jobId: string): Promise<EditorJob | null> {
  const { data } = await supabase
    .from("timetable_jobs")
    .select("id, section_ids, status, is_published, published_at, algorithm_mode, metrics")
    .eq("id", jobId)
    .eq("department_id", admin.departmentId)
    .maybeSingle()
  return data?.status === "completed" ? ({ ...data, section_ids: data.section_ids || [], metrics: data.metrics || {} } as EditorJob) : null
}

/** Slots of a timetable; for one that was replaced since, the copy kept when it was replaced */
export async function getJobSlots(supabase: Supabase, job: EditorJob): Promise<SlotRow[]> {
  const { data, error } = await selectAll(() => supabase.from("timetable_optimized").select("*").eq("job_id", job.id).order("id"))
  if (error) throw new Error(error.message)
  if (job.is_published) return data
  // The column exists once scripts/025 has been run; without it there is nothing to restore
  const { data: archive } = await supabase.from("timetable_jobs").select("archived_slots").eq("id", job.id).maybeSingle()
  const packed = (archive?.archived_slots || []) as PackedSlot[]
  if (packed.length <= data.length) return data
  return packed.map(([section_id, subject_id, faculty_id, classroom_id, day_of_week, start_period, end_period]) => ({
    section_id, subject_id, faculty_id, classroom_id, day_of_week, start_period, end_period,
  }))
}

export async function loadEditorProblem(supabase: Supabase, collegeId: string, sectionIds: string[], rows: SlotRow[], teachers: Record<string, string>): Promise<EditorProblem> {
  const [assigned, rooms, committed, faculty, sections] = await Promise.all([
    selectAll(() =>
      supabase
        .from("section_subjects")
        .select("id, section_id, subject_id, faculty_id, sections(name, student_count, year_level), subjects(name, code, subject_type, periods_per_week)")
        .in("section_id", sectionIds)
        .order("id"),
    ),
    selectAll(() => supabase.from("classrooms").select("id, name, capacity, room_type").eq("college_id", collegeId).order("id")),
    selectAll(() =>
      supabase.from("committed_timetable").select("id, section_id, faculty_id, classroom_id, day_of_week, start_period, end_period").eq("college_id", collegeId).order("id"),
    ),
    selectAll(() => supabase.from("faculty").select("id, code, name").eq("college_id", collegeId).order("id")),
    selectAll(() => supabase.from("sections").select("id, name").eq("college_id", collegeId).order("id")),
  ])
  for (const r of [assigned, rooms, committed, faculty, sections]) if (r.error) throw new Error(r.error.message)

  const subjectIds = [...new Set(assigned.data.map((a) => a.subject_id as string))]
  const mapped = subjectIds.length > 0 ? await selectAll(() => supabase.from("subject_faculty").select("id, subject_id, faculty_id").in("subject_id", subjectIds).order("id")) : { data: [], error: null }
  if (mapped.error) throw new Error(mapped.error.message)
  const teachersOf = new Map<string, Set<string>>()
  const allow = (subjectId: string, facultyId: string) => {
    if (!teachersOf.has(subjectId)) teachersOf.set(subjectId, new Set())
    teachersOf.get(subjectId)!.add(facultyId)
  }
  for (const m of mapped.data) allow(m.subject_id, m.faculty_id)
  for (const a of assigned.data) allow(a.subject_id, a.faculty_id)
  for (const r of rows) allow(r.subject_id, r.faculty_id)

  const courses: EditorCourse[] = assigned.data.map((a) => {
    const key = `${a.section_id}|${a.subject_id}`
    const teacherIds = [...(teachersOf.get(a.subject_id) || [])]
    return {
      key, sectionId: a.section_id, sectionName: a.sections.name, subjectId: a.subject_id, subjectName: a.subjects.name, subjectCode: a.subjects.code,
      type: a.subjects.subject_type, periods: a.subjects.periods_per_week, students: a.sections.student_count, yearLevel: a.sections.year_level,
      facultyId: teacherIds.includes(teachers[key]) ? teachers[key] : a.faculty_id, teacherIds,
    }
  })
  courses.sort((a, b) => a.yearLevel - b.yearLevel || a.sectionName.localeCompare(b.sectionName) || a.subjectCode.localeCompare(b.subjectCode))

  const teacherIds = [...new Set(courses.flatMap((c) => c.teacherIds))]
  const availability: Record<string, string[]> = {}
  if (teacherIds.length > 0) {
    const { data, error } = await selectAll(() =>
      supabase.from("faculty_availability").select("id, faculty_id, day_of_week, start_period, end_period").in("faculty_id", teacherIds).order("id"),
    )
    if (error) throw new Error(error.message)
    for (const a of data) for (let p = a.start_period; p <= a.end_period; p++) (availability[a.faculty_id] ??= []).push(slotKey(a.day_of_week, p))
  }

  const own = new Set(sectionIds)
  const sectionName = new Map(sections.data.map((s) => [s.id as string, s.name as string]))
  const relevant = new Set(teacherIds)
  const busyFaculty: EditorProblem["busyFaculty"] = {}
  const busyRooms: EditorProblem["busyRooms"] = {}
  for (const c of committed.data) {
    if (own.has(c.section_id)) continue
    const who = sectionName.get(c.section_id) ?? "another class"
    for (let p = c.start_period; p <= c.end_period; p++) {
      const cell = slotKey(c.day_of_week, p)
      if (relevant.has(c.faculty_id)) (busyFaculty[c.faculty_id] ??= {})[cell] = who
      ;(busyRooms[c.classroom_id] ??= {})[cell] = who
    }
  }

  const used = new Set([...teacherIds, ...rows.map((r) => r.faculty_id)])
  return {
    courses,
    rooms: rooms.data.map((r) => ({ id: r.id, name: r.name, capacity: r.capacity, roomType: r.room_type })),
    faculty: faculty.data.filter((f) => used.has(f.id)).map((f) => ({ id: f.id, code: f.code, name: f.name })),
    availability,
    busyFaculty,
    busyRooms,
  }
}

/** Stored rows as editor slots. Classes whose subject was removed from the section are left out. */
export function toEditorSlots(rows: SlotRow[], courses: EditorCourse[], locks: string[]): { slots: EditorSlot[]; dropped: number } {
  const known = new Map(courses.map((c) => [c.key, c]))
  const locked = new Set(locks)
  const slots: EditorSlot[] = []
  let dropped = 0
  for (const r of rows) {
    const c = known.get(`${r.section_id}|${r.subject_id}`)
    if (!c) {
      dropped++
      continue
    }
    const base = { course: c.key, facultyId: r.faculty_id, roomId: r.classroom_id, day: r.day_of_week }
    // Theory is edited one period at a time; a lab is one block
    const starts = c.type === "lab" ? [r.start_period] : Array.from({ length: r.end_period - r.start_period + 1 }, (_, i) => r.start_period + i)
    for (const start of starts) {
      const slot = { ...base, start, length: c.type === "lab" ? r.end_period - r.start_period + 1 : 1 }
      slots.push({ ...slot, id: lockKey(slot), ...(locked.has(lockKey(slot)) ? { locked: true } : {}) })
    }
  }
  return { slots, dropped }
}

/** Checks slots sent by the browser against the loaded problem; returns a message if one is not usable */
export function checkSlots(value: unknown, problem: EditorProblem): { slots: EditorSlot[] } | { message: string } {
  if (!Array.isArray(value) || value.length > 5000) return { message: "Invalid timetable" }
  const courses = new Map(problem.courses.map((c) => [c.key, c]))
  const rooms = new Set(problem.rooms.map((r) => r.id))
  const placed = new Map<string, number>()
  const slots: EditorSlot[] = []
  for (const [i, v] of value.entries()) {
    const c = courses.get(v?.course)
    if (!c) return { message: "A subject was removed from one of these classes. Reload the page." }
    const whole = [v.day, v.start, v.length].every((x) => Number.isInteger(x))
    if (!whole || v.day < 0 || v.day > 5 || v.start < 1 || v.length < 1 || v.start + v.length - 1 > 8) return { message: "Invalid time in the timetable" }
    if (!rooms.has(v.roomId)) return { message: `${c.subjectCode} (${c.sectionName}) has no room` }
    if (!c.teacherIds.includes(v.facultyId)) return { message: `The teacher chosen for ${c.subjectCode} (${c.sectionName}) does not teach this subject` }
    const total = (placed.get(c.key) || 0) + v.length
    if (total > c.periods) return { message: `${c.subjectCode} (${c.sectionName}) is placed more than ${c.periods} times` }
    placed.set(c.key, total)
    slots.push({ id: String(i), course: c.key, facultyId: v.facultyId, roomId: v.roomId, day: v.day, start: v.start, length: v.length, ...(v.locked === true ? { locked: true } : {}) })
  }
  return { slots }
}

export function toSlots(slots: EditorSlot[], problem: EditorProblem): TimetableSlot[] {
  const courses = new Map(problem.courses.map((c) => [c.key, c]))
  return slots.map((s) => {
    const c = courses.get(s.course)!
    return {
      sectionId: c.sectionId, subjectId: c.subjectId, facultyId: s.facultyId, classroomId: s.roomId,
      day: s.day as DayOfWeek, startPeriod: s.start as Period, endPeriod: (s.start + s.length - 1) as Period,
    }
  })
}

export function courseAssignments(problem: EditorProblem): CourseAssignment[] {
  const code = new Map(problem.faculty.map((f) => [f.id, f.code]))
  return problem.courses.map((c) => ({
    sectionId: c.sectionId, sectionName: c.sectionName, subjectId: c.subjectId, subjectName: c.subjectName, subjectCode: c.subjectCode,
    subjectType: c.type, periodsPerWeek: c.periods, facultyId: c.facultyId, facultyCode: code.get(c.facultyId) ?? "", studentCount: c.students, yearLevel: c.yearLevel,
  }))
}

export function availabilityRows(problem: EditorProblem) {
  return Object.entries(problem.availability).flatMap(([facultyId, keys]) =>
    keys.map((k) => {
      const [day, p] = k.split("-").map(Number)
      return { facultyId, dayOfWeek: day as DayOfWeek, startPeriod: p as Period, endPeriod: p as Period }
    }),
  )
}

/** The same scores and rule check that generated timetables get */
export function summarize(slots: EditorSlot[], problem: EditorProblem) {
  const occupancy = buildOccupancy([])
  for (const [id, cells] of Object.entries(problem.busyFaculty)) occupancy.facultyBusy.set(id, new Set(Object.keys(cells)))
  for (const [id, cells] of Object.entries(problem.busyRooms)) occupancy.roomBusy.set(id, new Set(Object.keys(cells)))
  const ctx = buildSchedulingContext(courseAssignments(problem), problem.rooms, availabilityRows(problem), occupancy)
  return summarizeTimetable(toSlots(slots, problem), ctx)
}

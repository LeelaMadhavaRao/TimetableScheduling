import type { getServiceClient, CurrentDepartmentAdmin } from "@/lib/server"
import { solverBusy, solverWeek } from "@/lib/solver"
import { Board, isBlock, toTimetableSlots, type EditorCourse, type EditorProblem, type EditorSlot, type Target } from "@/lib/timetable-editor"
import { buildSchedulingContext } from "@/supabase/functions/_shared/constraints"
import { type Activity, expandGroup } from "@/supabase/functions/_shared/linked"
import { summarizeTimetable } from "@/supabase/functions/_shared/metrics"
import { buildOccupancy, slotKey, type CourseAssignment, type TimetableSlot } from "@/supabase/functions/_shared/scheduling-types"
import { loadGroups, loadWeek, sectionKeyOf, selectAll, teacherWishes, toSlotRows, type PackedSlot } from "@/supabase/functions/_shared/supabase-context"
import { dayCount, DEFAULT_WEEK, periodCount } from "@/supabase/functions/_shared/week"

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
  link_id?: string | null
  batch?: string | null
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
  return packed.map(([section_id, subject_id, faculty_id, classroom_id, day_of_week, start_period, end_period, link_id, batch]) => ({
    section_id, subject_id, faculty_id, classroom_id, day_of_week, start_period, end_period, link_id, batch,
  }))
}

const KIND_TEXT = { batches: "Lab batches", combined: "Combined class" } as const

/** One session of a linked class as something the editor can place */
function linkedCourse(a: Activity, sections: Map<string, { name: string; yearLevel: number }>, codes: Map<string, string>, subjectNames = new Map<string, string>()): EditorCourse {
  return {
    key: `link|${a.linkId}`, sectionId: a.sectionIds[0], sectionName: a.sectionIds.map((id) => sections.get(id)?.name ?? "").join(" + "),
    subjectId: "", subjectName: `${a.name} (${KIND_TEXT[a.kind]})`, subjectCode: [...new Set(a.parts.map((p) => codes.get(p.subjectId) ?? "?"))].join("/"),
    type: a.parts.every((p) => p.roomType === "lab") ? "lab" : "theory", periods: a.length, facultyId: "", students: Math.max(...a.parts.map((p) => p.seats)),
    yearLevel: Math.max(...a.yearLevels), teacherIds: [], link: a,
    partNames: a.parts.map((p) => [codes.get(p.subjectId) ?? "?", p.batch].filter(Boolean).join(" · ")),
    partSubjects: a.parts.map((p) => subjectNames.get(p.subjectId) ?? codes.get(p.subjectId) ?? "?"),
  }
}

export async function loadEditorProblem(supabase: Supabase, collegeId: string, sectionIds: string[], rows: SlotRow[], teachers: Record<string, string>): Promise<EditorProblem> {
  const [week, assigned, rooms, committed, faculty, sections] = await Promise.all([
    loadWeek(supabase, collegeId),
    selectAll(() =>
      supabase
        .from("section_subjects")
        .select("id, section_id, subject_id, faculty_id, sections(name, student_count, year_level), subjects(*)")
        .in("section_id", sectionIds)
        .order("id"),
    ),
    selectAll(() => supabase.from("classrooms").select("id, name, capacity, room_type").eq("college_id", collegeId).order("id")),
    selectAll(() =>
      supabase.from("committed_timetable").select("id, section_id, faculty_id, classroom_id, day_of_week, start_period, end_period").eq("college_id", collegeId).order("id"),
    ),
    selectAll(() => supabase.from("faculty").select("*").eq("college_id", collegeId).order("id")),
    selectAll(() => supabase.from("sections").select("id, name, year_level, student_count, department_id").eq("college_id", collegeId).order("id")),
  ])
  for (const r of [assigned, rooms, committed, faculty, sections]) if (r.error) throw new Error(r.error.message)

  const own = new Set(sectionIds)
  const known = new Map(sections.data.map((s) => [s.id as string, { id: s.id as string, name: s.name as string, yearLevel: s.year_level as number, studentCount: s.student_count as number }]))
  const departments = [...new Set(sections.data.filter((s) => own.has(s.id) && s.department_id).map((s) => s.department_id as string))]
  const groups = (await Promise.all(departments.map((d) => loadGroups(supabase, d)))).flat().filter((g) => g.sectionIds.every((id) => own.has(id)))
  const activities = groups.flatMap((g) => expandGroup(g, known, week.rules.seats))
  const inGroup = new Set(activities.flatMap((a) => a.parts.flatMap((p) => p.sectionIds.map((id) => `${id}|${p.subjectId}`))))
  const groupSubjects = [...new Set(activities.flatMap((a) => a.parts.map((p) => p.subjectId)))]
  const named = groupSubjects.length > 0 ? await supabase.from("subjects").select("id, code, name").in("id", groupSubjects) : { data: [], error: null }
  if (named.error) throw new Error(named.error.message)
  const codes = new Map((named.data || []).map((s) => [s.id as string, s.code as string]))
  const subjectNames = new Map((named.data || []).map((s) => [s.id as string, s.name as string]))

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

  const courses: EditorCourse[] = assigned.data.filter((a) => !inGroup.has(`${a.section_id}|${a.subject_id}`)).map((a) => {
    const key = `${a.section_id}|${a.subject_id}`
    const teacherIds = [...(teachersOf.get(a.subject_id) || [])]
    return {
      key, sectionId: a.section_id, sectionName: a.sections.name, subjectId: a.subject_id, subjectName: a.subjects.name, subjectCode: a.subjects.code,
      type: a.subjects.subject_type, periods: a.subjects.periods_per_week, students: a.sections.student_count, yearLevel: a.sections.year_level,
      facultyId: teacherIds.includes(teachers[key]) ? teachers[key] : a.faculty_id, teacherIds,
      ...(a.subjects.block_length ? { blockLength: a.subjects.block_length } : {}),
    }
  })
  courses.push(...activities.map((a) => linkedCourse(a, known, codes, subjectNames)))
  courses.sort((a, b) => a.yearLevel - b.yearLevel || a.sectionName.localeCompare(b.sectionName) || a.subjectCode.localeCompare(b.subjectCode))

  const teacherIds = [...new Set(courses.flatMap((c) => c.link?.parts.map((p) => p.facultyId) ?? c.teacherIds))]
  const availability: Record<string, string[]> = {}
  if (teacherIds.length > 0) {
    const { data, error } = await selectAll(() =>
      supabase.from("faculty_availability").select("id, faculty_id, day_of_week, start_period, end_period").in("faculty_id", teacherIds).order("id"),
    )
    if (error) throw new Error(error.message)
    for (const a of data) for (let p = a.start_period; p <= a.end_period; p++) (availability[a.faculty_id] ??= []).push(slotKey(a.day_of_week, p))
  }

  const relevant = new Set(teacherIds)
  const busyFaculty: EditorProblem["busyFaculty"] = {}
  const busyRooms: EditorProblem["busyRooms"] = {}
  for (const c of committed.data) {
    if (own.has(c.section_id)) continue
    const who = known.get(c.section_id)?.name ?? "another class"
    for (let p = c.start_period; p <= c.end_period; p++) {
      const cell = slotKey(c.day_of_week, p)
      if (relevant.has(c.faculty_id)) (busyFaculty[c.faculty_id] ??= {})[cell] = who
      ;(busyRooms[c.classroom_id] ??= {})[cell] = who
    }
  }

  const used = new Set([...teacherIds, ...rows.map((r) => r.faculty_id)])
  const wishes = teacherWishes(faculty.data.filter((f) => used.has(f.id)))
  return {
    week,
    teacherMax: Object.fromEntries(wishes.teacherPerDay),
    avoid: Object.fromEntries([...wishes.avoid].map(([id, keys]) => [id, [...keys]])),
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
  const linked = new Map<string, SlotRow[]>()
  for (const r of rows) {
    if (r.link_id) {
      linked.set(r.link_id, [...(linked.get(r.link_id) || []), r])
      continue
    }
    const c = known.get(`${r.section_id}|${r.subject_id}`)
    if (!c) {
      dropped++
      continue
    }
    const base = { course: c.key, facultyId: r.faculty_id, roomId: r.classroom_id, day: r.day_of_week }
    // Theory is edited one period at a time; a lab is one block
    const starts = isBlock(c) ? [r.start_period] : Array.from({ length: r.end_period - r.start_period + 1 }, (_, i) => r.start_period + i)
    for (const start of starts) {
      const slot = { ...base, start, length: isBlock(c) ? r.end_period - r.start_period + 1 : 1 }
      slots.push({ ...slot, id: lockKey(slot), ...(locked.has(lockKey(slot)) ? { locked: true } : {}) })
    }
  }
  for (const [linkId, own] of linked) {
    const c = known.get(`link|${linkId}`)
    const rooms = c?.link?.parts.map((p) => own.find((r) => r.subject_id === p.subjectId && (r.batch ?? null) === p.batch)?.classroom_id)
    const start = own[0].start_period
    const length = own[0].end_period - start + 1
    // The group was changed or removed since: its classes go back to the list "To place"
    if (!c?.link || !rooms || rooms.some((r) => !r) || length !== c.link.length || own.length !== c.link.parts.reduce((n, p) => n + p.sectionIds.length, 0)) {
      dropped++
      continue
    }
    const slot = { course: c.key, facultyId: "", roomId: rooms[0]!, rooms: rooms as string[], day: own[0].day_of_week, start, length }
    slots.push({ ...slot, id: lockKey(slot), ...(locked.has(lockKey(slot)) ? { locked: true } : {}) })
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
  const week = problem.week ?? DEFAULT_WEEK
  for (const [i, v] of value.entries()) {
    const c = courses.get(v?.course)
    if (!c) return { message: "A subject was removed from one of these classes. Reload the page." }
    const whole = [v.day, v.start, v.length].every((x) => Number.isInteger(x))
    if (!whole || v.day < 0 || v.day >= dayCount(week) || v.start < 1 || v.length < 1 || v.start + v.length - 1 > periodCount(week)) return { message: "Invalid time in the timetable" }
    if (c.link && (!Array.isArray(v.rooms) || v.rooms.length !== c.link.parts.length || v.length !== c.link.length)) return { message: `${c.subjectCode} (${c.sectionName}) was changed. Reload the page.` }
    const used: unknown[] = c.link ? v.rooms : [v.roomId]
    if (!used.every((r) => typeof r === "string" && rooms.has(r))) return { message: `${c.subjectCode} (${c.sectionName}) has no room` }
    if (!c.link && !c.teacherIds.includes(v.facultyId)) return { message: `The teacher chosen for ${c.subjectCode} (${c.sectionName}) does not teach this subject` }
    const total = (placed.get(c.key) || 0) + v.length
    if (total > c.periods) return { message: `${c.subjectCode} (${c.sectionName}) is placed more than ${c.periods} times` }
    placed.set(c.key, total)
    slots.push({ id: String(i), course: c.key, facultyId: c.link ? "" : v.facultyId, roomId: used[0] as string, ...(c.link ? { rooms: used as string[] } : {}), day: v.day, start: v.start, length: v.length, ...(v.locked === true ? { locked: true } : {}) })
  }
  return { slots }
}

export const toSlots = (slots: EditorSlot[], problem: EditorProblem): TimetableSlot[] => toTimetableSlots(slots, new Map(problem.courses.map((c) => [c.key, c])))
export const isLinked = (s: Pick<EditorSlot, "course">): boolean => s.course.startsWith("link|")

export function courseAssignments(problem: EditorProblem): CourseAssignment[] {
  const code = new Map(problem.faculty.map((f) => [f.id, f.code]))
  return problem.courses.filter((c) => !c.link).map((c) => ({
    sectionId: c.sectionId, sectionName: c.sectionName, subjectId: c.subjectId, subjectName: c.subjectName, subjectCode: c.subjectCode,
    subjectType: c.type, periodsPerWeek: c.periods, facultyId: c.facultyId, facultyCode: code.get(c.facultyId) ?? "", studentCount: c.students, yearLevel: c.yearLevel,
    ...(c.blockLength ? { blockLength: c.blockLength } : {}),
  }))
}

export function availabilityRows(problem: EditorProblem) {
  return Object.entries(problem.availability).flatMap(([facultyId, keys]) =>
    keys.map((k) => {
      const [day, p] = k.split("-").map(Number)
      return { facultyId, dayOfWeek: day, startPeriod: p, endPeriod: p }
    }),
  )
}

const occupancyOf = (problem: EditorProblem) => {
  const occupancy = buildOccupancy([])
  for (const [id, cells] of Object.entries(problem.busyFaculty)) occupancy.facultyBusy.set(id, new Set(Object.keys(cells)))
  for (const [id, cells] of Object.entries(problem.busyRooms)) occupancy.roomBusy.set(id, new Set(Object.keys(cells)))
  return occupancy
}

/** The same scores and rule check that generated timetables get */
export function summarize(slots: EditorSlot[], problem: EditorProblem) {
  const options = {
    week: problem.week,
    fixed: toSlots(slots.filter(isLinked), problem),
    teacherPerDay: new Map(Object.entries(problem.teacherMax ?? {})),
    avoid: new Map(Object.entries(problem.avoid ?? {}).map(([id, keys]) => [id, new Set(keys)])),
  }
  const ctx = buildSchedulingContext(courseAssignments(problem), problem.rooms, availabilityRows(problem), occupancyOf(problem), options)
  const summary = summarizeTimetable(toSlots(slots.filter((s) => !isLinked(s)), problem), ctx)
  // A linked session without a time is missing like any other class
  const placed = new Set(slots.map((s) => s.course))
  const linked = problem.courses.filter((c) => c.link)
  const missing = linked.filter((c) => !placed.has(c.key)).reduce((n, c) => n + c.periods, 0)
  const hard = summary.hard
  hard.requiredPeriods += linked.reduce((n, c) => n + c.periods, 0)
  hard.coverageDeficitPeriods += missing
  hard.totalViolations += missing
  hard.scheduledPeriods = hard.requiredPeriods - hard.coverageDeficitPeriods
  hard.coveragePercent = hard.requiredPeriods > 0 ? (hard.scheduledPeriods / hard.requiredPeriods) * 100 : 100
  return summary
}

/** Everything of the editor problem the solver service needs, with linked classes as fixed */
export function solverProblem(slots: EditorSlot[], problem: EditorProblem) {
  const { facultyBusy, roomBusy } = occupancyOf(problem)
  return {
    courses: courseAssignments(problem), rooms: problem.rooms, availability: availabilityRows(problem),
    ...solverBusy(facultyBusy, roomBusy, toSlots(slots.filter(isLinked), problem)),
    ...solverWeek(problem.week ?? DEFAULT_WEEK, problem.teacherMax ?? {}),
  }
}

const tuple = (r: SlotRow) => [r.section_id, r.subject_id, r.faculty_id, r.classroom_id, r.day_of_week, r.start_period, r.end_period, r.link_id ?? "", r.batch ?? ""].join("|")

interface Edit {
  job: EditorJob
  stored: SlotRow[]
  problem: EditorProblem
  slots: EditorSlot[]
  teachers: Record<string, string>
}

/**
 * Stores an edit. Generated and published timetables are never overwritten: the first save makes
 * an edited copy, later saves update that copy. The caller has compared the revision.
 */
export async function saveEdit(supabase: Supabase, admin: CurrentDepartmentAdmin, { job, stored, problem, slots, teachers }: Edit) {
  const previous = job.metrics.editor
  const editable = !!previous && !job.published_at
  const summary = summarize(slots, problem)
  const meta: EditorMeta = {
    rev: editable ? previous.rev + 1 : 1,
    locks: slots.filter((s) => s.locked).map(lockKey),
    teachers: Object.fromEntries(Object.entries(teachers).filter(([k]) => problem.courses.some((c) => c.key === k))),
    sourceJobId: editable ? previous.sourceJobId : job.id,
  }
  const rows = (jobId: string) => toSlotRows(jobId, toSlots(slots, problem), admin.id, summary.quality)
  const finished = {
    status: "completed",
    progress: 100,
    message: "Edited by hand",
    updated_at: new Date().toISOString(),
    metrics: { mode: job.algorithm_mode, final: summary, editor: meta },
  }

  if (!editable) {
    const { data: copy, error } = await supabase
      .from("timetable_jobs")
      .insert({
        status: "optimizing", progress: 90, message: "Saving edited timetable...", created_by: admin.id, college_id: admin.collegeId, department_id: admin.departmentId,
        section_ids: job.section_ids, section_key: sectionKeyOf(job.section_ids), algorithm_mode: job.algorithm_mode, run_type: "reschedule", parent_job_id: job.id,
      })
      .select("id")
      .single()
    if (error) throw new Error(error.message)
    const { error: insertError } = slots.length > 0 ? await supabase.from("timetable_optimized").insert(rows(copy.id)) : { error: null }
    const { error: updateError } = insertError ? { error: insertError } : await supabase.from("timetable_jobs").update(finished).eq("id", copy.id)
    if (updateError) {
      await supabase.from("timetable_jobs").delete().eq("id", copy.id)
      throw new Error(updateError.message)
    }
    return { jobId: copy.id, rev: meta.rev, hard: summary.hard }
  }

  // Only the rows that differ are written. New rows go in first, so a failure half way never loses a class.
  const wanted = rows(job.id)
  const spare = new Map<string, string[]>()
  for (const r of stored) spare.set(tuple(r), [...(spare.get(tuple(r)) || []), r.id!])
  const added = wanted.filter((r) => !spare.get(tuple(r))?.pop())
  const removed = [...spare.values()].flat()
  if (added.length > 0) {
    const { error } = await supabase.from("timetable_optimized").insert(added)
    if (error) throw new Error(error.message)
  }
  for (let i = 0; i < removed.length; i += 100) {
    const { error } = await supabase.from("timetable_optimized").delete().in("id", removed.slice(i, i + 100))
    if (error) throw new Error(error.message)
  }
  const { error } = await supabase.from("timetable_jobs").update(finished).eq("id", job.id)
  if (error) throw new Error(error.message)
  return { jobId: job.id, rev: meta.rev, hard: summary.hard }
}

/** The class a person means, and what moving it to a time would do */
export function findMove(problem: EditorProblem, slots: EditorSlot[], wanted: { course?: unknown; day?: unknown; start?: unknown; toDay?: unknown; toStart?: unknown }): { slot: EditorSlot; target: Target; board: Board } | { message: string } {
  const board = new Board(problem, slots)
  const slot = slots.find((s) => s.course === wanted.course && s.day === wanted.day && s.start === wanted.start)
  if (!slot) return { message: "That class is no longer at this time. Ask again." }
  const { toDay, toStart } = wanted
  if (!Number.isInteger(toDay) || !Number.isInteger(toStart) || (toDay as number) < 0 || (toDay as number) >= board.days || (toStart as number) < 1 || (toStart as number) > board.periods) return { message: "That time is not part of your week" }
  const target = board.target(slot, toDay as number, toStart as number)
  return target.slots.length > 0 ? { slot, target, board } : { message: target.notes.join(". ") }
}

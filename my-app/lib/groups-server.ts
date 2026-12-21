import type { getServiceClient, CurrentDepartmentAdmin } from "@/lib/server"
import { expandGroup, groupProblem, roomsForParts, type ClassGroup, type GroupKind } from "@/supabase/functions/_shared/linked"
import { loadGroups, loadWeek, selectAll } from "@/supabase/functions/_shared/supabase-context"
import { calendarProblem, openDays, periodCount, type Week } from "@/supabase/functions/_shared/week"

// Linked classes: lab batches and combined classes. Called after the session has been checked.

type Db = ReturnType<typeof getServiceClient>

export interface GroupsData {
  groups: ClassGroup[]
  sections: { id: string; name: string; year: number; students: number; subjects: Record<string, string> }[]
  /** Subjects of the department, plus any its classes have from elsewhere */
  subjects: { id: string; name: string; code: string; type: "theory" | "lab"; periods: number; teachers: string[] }[]
  teachers: { id: string; name: string; code: string }[]
  rooms: { id: string; name: string; capacity: number; roomType: "theory" | "lab" }[]
  week: Week
}

const need = <T extends { error: { message: string } | null }>(r: T): T => {
  if (r.error) throw r.error
  return r
}

export async function loadGroupsData(db: Db, admin: CurrentDepartmentAdmin): Promise<GroupsData> {
  const [week, sections, subjects, teachers, rooms] = await Promise.all([
    loadWeek(db, admin.collegeId),
    selectAll(() => db.from("sections").select("id, name, year_level, student_count").eq("department_id", admin.departmentId).order("id")),
    selectAll(() => db.from("subjects").select("id, name, code, subject_type, periods_per_week, department_id, subject_faculty(faculty_id)").eq("college_id", admin.collegeId).order("id")),
    selectAll(() => db.from("faculty").select("id, name, code").eq("college_id", admin.collegeId).eq("is_active", true).order("name").order("id")),
    selectAll(() => db.from("classrooms").select("id, name, capacity, room_type").eq("college_id", admin.collegeId).order("id")),
  ])
  for (const r of [sections, subjects, teachers, rooms]) need(r)
  const list = await loadGroups(db, admin.departmentId)
  const ids = sections.data.map((s) => s.id as string)
  const assigned = need(await selectAll(() => db.from("section_subjects").select("id, section_id, subject_id, faculty_id, sections!inner(department_id)").eq("sections.department_id", admin.departmentId).order("id")))
  const inUse = new Set([...assigned.data.map((a) => a.subject_id as string), ...list.flatMap((g) => g.options.map((o) => o.subjectId))])
  return {
    groups: list,
    sections: sections.data
      .filter((s) => ids.includes(s.id))
      .map((s) => ({
        id: s.id, name: s.name, year: s.year_level, students: s.student_count,
        subjects: Object.fromEntries(assigned.data.filter((a) => a.section_id === s.id).map((a) => [a.subject_id, a.faculty_id])),
      }))
      .sort((a, b) => a.year - b.year || a.name.localeCompare(b.name, "en", { numeric: true })),
    subjects: subjects.data
      .filter((s) => s.department_id === admin.departmentId || inUse.has(s.id))
      .map((s) => ({ id: s.id, name: s.name, code: s.code, type: s.subject_type, periods: s.periods_per_week, teachers: (s.subject_faculty || []).map((f: { faculty_id: string }) => f.faculty_id) }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    teachers: teachers.data as GroupsData["teachers"],
    rooms: rooms.data.map((r) => ({ id: r.id, name: r.name, capacity: r.capacity, roomType: r.room_type })),
    week,
  }
}

/** Checks a group from the form against this department's own data */
export function readGroup(value: unknown, data: GroupsData): { group: ClassGroup } | { message: string } {
  const v = (value ?? {}) as Record<string, unknown>
  const kind = v.kind as GroupKind
  if (!["batches", "combined"].includes(kind)) return { message: "Choose lab batches or a combined class" }
  const options = (Array.isArray(v.options) ? v.options : []).slice(0, 12).map((o: Record<string, unknown>) => ({ subject: data.subjects.find((s) => s.id === o?.subjectId), facultyId: String(o?.facultyId ?? ""), }))
  const sections = (Array.isArray(v.sectionIds) ? v.sectionIds : []).map((id) => data.sections.find((s) => s.id === id))
  if (sections.some((s) => !s)) return { message: "One of the classes is not in your department" }
  if (options.some((o) => !o.subject)) return { message: "Choose a subject in every row" }
  const noTeacher = options.find((o) => !data.teachers.some((t) => t.id === o.facultyId))
  if (noTeacher) return { message: `Choose a teacher for ${noTeacher.subject!.name}` }
  if (kind === "batches" && options.some((o) => o.subject!.type !== "lab")) return { message: "Batches rotate round labs. Choose lab subjects only." }
  const whole = (x: unknown) => (Number.isInteger(x) ? (x as number) : 0)
  const group: ClassGroup = {
    id: typeof v.id === "string" ? v.id : "", kind, name: String(v.name ?? "").trim().slice(0, 80), sectionIds: [...new Set(sections.map((s) => s!.id))],
    sessions: kind === "batches" ? 1 : whole(v.sessions), length: whole(v.length), batches: kind === "batches" ? whole(v.batches) : 0,
    options: options.map((o) => ({ subjectId: o.subject!.id, facultyId: o.facultyId, roomType: o.subject!.type })),
  }
  const problem = groupProblem(group)
  if (problem) return { message: problem }
  for (const other of data.groups) {
    if (other.id === group.id) continue
    const section = other.sectionIds.find((id) => group.sectionIds.includes(id))
    const subject = section && other.options.find((o) => group.options.some((x) => x.subjectId === o.subjectId))
    if (subject) return { message: `${data.subjects.find((s) => s.id === subject.subjectId)?.name} of ${data.sections.find((s) => s.id === section)?.name} is already in "${other.name}"` }
  }
  const years = sections.map((s) => s!.year)
  const fits = openDays(data.week).some((d) => Array.from({ length: periodCount(data.week) }, (_, i) => i + 1).some((p) => years.every((y) => !calendarProblem(data.week, d, p, p + group.length - 1, y))))
  if (!fits) return { message: `${group.length} periods in a row do not fit into any day of your timings` }
  const room = roomProblem(group, data)
  return room ? { message: room } : { group }
}

/** Says at once when the college has no rooms for a group, even with all of them free */
function roomProblem(group: ClassGroup, data: GroupsData): string | null {
  const known = new Map(data.sections.map((s) => [s.id, { id: s.id, name: s.name, yearLevel: s.year, studentCount: s.students }]))
  for (const a of expandGroup(group, known, data.week.rules.seats)) {
    if (roomsForParts(a.parts, data.rooms, () => true)) continue
    for (const type of ["theory", "lab"] as const) {
      const parts = a.parts.filter((p) => p.roomType === type)
      if (parts.length === 0 || roomsForParts(parts, data.rooms, () => true)) continue
      const what = type === "lab" ? "lab" : "classroom"
      const seats = Math.max(...parts.map((p) => p.seats))
      const largest = Math.max(0, ...data.rooms.filter((r) => r.roomType === type).map((r) => r.capacity))
      if (largest < seats) return largest === 0 ? `Your college has no ${what}` : `This needs a ${what} with ${seats} seats; your largest has ${largest}. ${group.kind === "combined" ? "Combine fewer classes, or ask your college administrator to add a bigger room" : "Use smaller groups, or ask your college administrator to add a bigger room"}.`
      return `This needs ${parts.length} ${what}s at the same time, with up to ${seats} seats. Your college does not have that many.`
    }
  }
  return null
}

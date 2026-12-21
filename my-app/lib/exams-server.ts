import { closedOn } from "@/lib/college-days"
import { loadDays } from "@/lib/college-server"
import { addDays, dayIndex } from "@/lib/cover"
import { naturalOrder, sittingKey, type ExamData, type ExamPlan, type ExamSetup } from "@/lib/exams"
import type { getServiceClient } from "@/lib/server"
import { loadGroups, loadWeek, selectAll } from "@/supabase/functions/_shared/supabase-context"

type Db = ReturnType<typeof getServiceClient>
type Scope = { departmentId: string; collegeId: string }

export interface ExamRow {
  id: string
  name: string
  setup: ExamSetup
  plan: ExamPlan
  is_published: boolean
  updated_at: string
}

export interface ExamChoices {
  sections: { id: string; name: string; year: number; students: number }[]
  rooms: { id: string; name: string; capacity: number; type: string }[]
  teachers: { id: string; name: string; own: boolean }[]
  papers: ExamData["papers"]
}

const need = <T extends { error: { message: string } | null }>(r: T): T => {
  if (r.error) throw r.error
  return r
}
const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3))

/** Papers of some classes: theory subjects, same subject together */
async function loadPapers(db: Db, admin: Scope, sectionIds: string[]): Promise<ExamData["papers"]> {
  const [groups, assigned] = await Promise.all([
    loadGroups(db, admin.departmentId),
    selectAll(() => db.from("section_subjects").select("id, section_id, subject_id, subjects(name, code, subject_type), sections!inner(department_id)").eq("sections.department_id", admin.departmentId).order("id")),
  ])
  need(assigned)
  const chosen = new Set(sectionIds)
  const ids = [...new Set(groups.flatMap((g) => g.options.map((o) => o.subjectId)))]
  const named = ids.length > 0 ? need(await db.from("subjects").select("id, name, code, subject_type").in("id", ids)).data! : []
  const subject = new Map(named.map((s) => [s.id as string, s as { name: string; code: string; subject_type: string }]))
  const papers = new Map<string, ExamData["papers"][number]>()
  const covered = new Set<string>()
  const add = (key: string, name: string, code: string, sectionId: string, subjectIds: string[]) => {
    if (!chosen.has(sectionId)) return
    const p = papers.get(key)
    if (!p) papers.set(key, { key, name, code, sectionIds: [sectionId], subjectIds })
    else if (!p.sectionIds.includes(sectionId)) p.sectionIds.push(sectionId)
  }
  for (const g of groups) {
    const theory = g.options.filter((o) => subject.get(o.subjectId)?.subject_type === "theory")
    for (const s of g.sectionIds) for (const o of g.options) covered.add(`${s}|${o.subjectId}`)
    if (theory.length === 0) continue
    for (const s of g.sectionIds) {
      for (const o of theory) add(`s:${o.subjectId}`, subject.get(o.subjectId)!.name, subject.get(o.subjectId)!.code, s, [o.subjectId])
    }
  }
  for (const a of assigned.data) {
    if (a.subjects?.subject_type === "theory" && !covered.has(`${a.section_id}|${a.subject_id}`)) add(`s:${a.subject_id}`, a.subjects.name, a.subjects.code, a.section_id, [a.subject_id])
  }
  return [...papers.values()].sort((a, b) => a.code.localeCompare(b.code))
}

export async function loadExamChoices(db: Db, admin: Scope): Promise<ExamChoices> {
  const [sections, rooms, teachers] = await Promise.all([
    selectAll(() => db.from("sections").select("id, name, year_level, student_count").eq("department_id", admin.departmentId).order("id")),
    selectAll(() => db.from("classrooms").select("id, name, capacity, room_type").eq("college_id", admin.collegeId).order("id")),
    selectAll(() => db.from("faculty").select("id, name, department_id").eq("college_id", admin.collegeId).eq("is_active", true).order("id")),
  ])
  for (const r of [sections, rooms, teachers]) need(r)
  return {
    sections: sections.data.map((s) => ({ id: s.id, name: s.name, year: s.year_level, students: s.student_count })).sort((a, b) => a.year - b.year || naturalOrder(a.name, b.name)),
    rooms: rooms.data.map((r) => ({ id: r.id, name: r.name, capacity: r.capacity, type: r.room_type })).sort((a, b) => b.type.localeCompare(a.type) || naturalOrder(a.name, b.name)),
    teachers: teachers.data.map((t) => ({ id: t.id, name: t.name, own: t.department_id === admin.departmentId })).sort((a, b) => Number(b.own) - Number(a.own) || a.name.localeCompare(b.name)),
    papers: await loadPapers(db, admin, sections.data.map((s) => s.id)),
  }
}

/** Everything the planner needs. Ids that are not in this college or department are left out. */
export async function loadExamData(db: Db, admin: Scope, setup: ExamSetup, examId: string | null): Promise<ExamData> {
  const [choices, mapping, week, days, committed, leaves, others] = await Promise.all([
    loadExamChoices(db, admin),
    selectAll(() => db.from("subject_faculty").select("id, subject_id, faculty_id, faculty!inner(college_id)").eq("faculty.college_id", admin.collegeId).order("id")),
    loadWeek(db, admin.collegeId),
    loadDays(db, admin.collegeId),
    selectAll(() => db.from("committed_timetable").select("id, section_id, faculty_id, classroom_id, day_of_week, start_period, end_period").eq("college_id", admin.collegeId).order("id")),
    selectAll(() => db.from("faculty_leaves").select("*").eq("college_id", admin.collegeId).eq("status", "approved").lte("from_date", setup.to).gte("to_date", setup.from).order("id")),
    selectAll(() => db.from("exam_timetables").select("id, plan").eq("college_id", admin.collegeId).eq("is_published", true).order("id")),
  ])
  for (const r of [mapping, committed, leaves, others]) need(r)
  const pick = <T extends { id: string }>(list: T[], ids: string[]) => list.filter((x) => ids.includes(x.id))
  const sections = pick(choices.sections, setup.sectionIds)
  const own = new Set(sections.map((s) => s.id))

  const busy: Record<string, string[]> = {}
  const mark = (id: string, key: string) => (busy[id] ??= []).push(key)
  const overlap = (start: string, end: string, i: number) => minutes(start) < minutes(setup.sessions[i].end) && minutes(setup.sessions[i].start) < minutes(end)
  const time = (p: number) => week.periods[Math.min(p, week.periods.length) - 1]
  for (let d = setup.from; d <= setup.to; d = addDays(d, 1)) {
    for (let i = 0; i < setup.sessions.length; i++) {
      const key = sittingKey(d, i)
      // Other classes go on as usual unless the calendar says there are none that day
      if (!closedOn(days, d)) {
        for (const c of committed.data) {
          if (own.has(c.section_id) || c.day_of_week !== dayIndex(d) || !overlap(time(c.start_period).start, time(c.end_period).end, i)) continue
          mark(c.faculty_id, key)
          mark(c.classroom_id, key)
        }
      }
      for (const l of leaves.data) {
        if (l.from_date <= d && d <= l.to_date && (!l.start_period || overlap(time(l.start_period).start, time(l.end_period).end, i))) mark(l.faculty_id, key)
      }
    }
  }
  for (const o of others.data as { id: string; plan: ExamPlan }[]) {
    if (o.id === examId) continue
    for (const s of o.plan.sittings) {
      if (s.date < setup.from || s.date > setup.to) continue
      const t = o.plan.sessions[s.session]
      setup.sessions.forEach((_, i) => {
        if (overlap(t.start, t.end, i)) for (const r of s.rooms) for (const id of [r.id, ...r.invigilators.map((x) => x.id)]) mark(id, sittingKey(s.date, i))
      })
    }
  }
  const closed: Record<string, string> = {}
  for (let d = setup.from; d <= setup.to; d = addDays(d, 1)) {
    const h = days.find((x) => x.kind === "holiday" && x.from_date <= d && d <= x.to_date)
    if (h) closed[d] = h.name
  }
  return {
    papers: await loadPapers(db, admin, [...own]),
    sections: sections.map((s) => ({ id: s.id, name: s.name, students: s.students })),
    rooms: pick(choices.rooms, setup.roomIds),
    teachers: pick(choices.teachers, setup.invigilatorIds).map((t) => ({ id: t.id, name: t.name, subjectIds: mapping.data.filter((m) => m.faculty_id === t.id).map((m) => m.subject_id as string) })),
    closed,
    busy: Object.fromEntries(Object.entries(busy).map(([id, keys]) => [id, [...new Set(keys)]])),
  }
}

/** Published exams of a department that are not over, without the invigilators: for the public page */
export async function loadPublicExams(db: Db, departmentId: string, today: string): Promise<{ id: string; name: string; plan: ExamPlan }[]> {
  // An error means scripts/027 has not been run: no exams
  const { data } = await db.from("exam_timetables").select("id, name, plan").eq("department_id", departmentId).eq("is_published", true).order("created_at")
  return ((data || []) as { id: string; name: string; plan: ExamPlan }[])
    .filter((e) => e.plan.sittings.some((s) => s.date >= today))
    .map((e) => ({ ...e, plan: { ...e.plan, problems: [], sittings: e.plan.sittings.map((s) => ({ ...s, rooms: s.rooms.map((r) => ({ ...r, invigilators: [] })) })) } }))
}

import type { CollegeDay } from "@/lib/college-days"
import { loadDays } from "@/lib/college-server"
import { loadPublicExams } from "@/lib/exams-server"
import type { PrintableSlot } from "@/lib/timetable-export"
import { getServiceClient } from "@/lib/server"
import { loadWeek, selectAll } from "@/supabase/functions/_shared/supabase-context"
import type { Week } from "@/supabase/functions/_shared/week"

export interface Shared {
  departmentId: string
  collegeId: string
  department: string
  college: string
  slots: PrintableSlot[]
  week: Week
  days: CollegeDay[]
  exams: Awaited<ReturnType<typeof loadPublicExams>>
  /** Today in India, where the colleges are */
  today: string
}

/** The department behind a share link, or null if the link is wrong or switched off */
export async function findShare(token: string): Promise<{ departmentId: string; collegeId: string; department: string; college: string } | null> {
  if (!/^[0-9a-f]{32}$/.test(token)) return null
  const { data: share } = await getServiceClient()
    .from("timetable_shares")
    .select("department_id, college_id, departments(name), timetable_administrators(institution_name)")
    .eq("token", token)
    .maybeSingle()
  return (
    share && {
      departmentId: share.department_id,
      collegeId: share.college_id,
      department: (share.departments as unknown as { name: string } | null)?.name ?? "Department",
      college: (share.timetable_administrators as unknown as { institution_name: string | null } | null)?.institution_name ?? "",
    }
  )
}

/** Published timetable behind a share link, or null if the link is wrong or switched off */
export async function loadShared(token: string): Promise<Shared | null> {
  const share = await findShare(token)
  if (!share) return null
  const db = getServiceClient()
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" })
  const [{ data, error }, week, days, exams] = await Promise.all([
    selectAll(() =>
      db
        .from("timetable_optimized")
        .select("*, sections(name, year_level), subjects(name, code, subject_type), faculty(name), classrooms(name), timetable_jobs!inner(is_published, department_id)")
        .eq("timetable_jobs.is_published", true)
        .eq("timetable_jobs.department_id", share.departmentId)
        .order("id"),
    ),
    loadWeek(db, share.collegeId),
    loadDays(db, share.collegeId),
    loadPublicExams(db, share.departmentId, today),
  ])
  if (error) throw new Error(error.message)
  return {
    ...share,
    week,
    days,
    exams,
    today,
    slots: data.map((s) => ({
      id: s.id, section_id: s.section_id, faculty_id: s.faculty_id, classroom_id: s.classroom_id, day_of_week: s.day_of_week, start_period: s.start_period, end_period: s.end_period,
      link_id: s.link_id ?? null, batch: s.batch ?? null,
      sections: s.sections, subjects: s.subjects, faculty: { name: s.faculty?.name ?? "", code: "" }, classrooms: s.classrooms,
    })),
  }
}

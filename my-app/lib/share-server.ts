import type { PrintableSlot } from "@/lib/timetable-export"
import { getServiceClient } from "@/lib/server"
import { selectAll } from "@/supabase/functions/_shared/supabase-context"

/** Published timetable behind a share link, or null if the link is wrong or switched off */
export async function loadShared(token: string): Promise<{ department: string; college: string; slots: PrintableSlot[] } | null> {
  if (!/^[0-9a-f]{32}$/.test(token)) return null
  const db = getServiceClient()
  const { data: share } = await db
    .from("timetable_shares")
    .select("department_id, departments(name), timetable_administrators(institution_name)")
    .eq("token", token)
    .maybeSingle()
  if (!share) return null
  const { data, error } = await selectAll(() =>
    db
      .from("timetable_optimized")
      .select(
        "id, section_id, faculty_id, classroom_id, day_of_week, start_period, end_period, sections(name, year_level), subjects(name, code, subject_type), faculty(name), classrooms(name), timetable_jobs!inner(is_published, department_id)",
      )
      .eq("timetable_jobs.is_published", true)
      .eq("timetable_jobs.department_id", share.department_id)
      .order("id"),
  )
  if (error) throw new Error(error.message)
  return {
    department: (share.departments as unknown as { name: string } | null)?.name ?? "Department",
    college: (share.timetable_administrators as unknown as { institution_name: string | null } | null)?.institution_name ?? "",
    slots: data.map((s) => ({
      id: s.id, section_id: s.section_id, faculty_id: s.faculty_id, classroom_id: s.classroom_id, day_of_week: s.day_of_week, start_period: s.start_period, end_period: s.end_period,
      sections: s.sections, subjects: s.subjects, faculty: { name: s.faculty?.name ?? "", code: "" }, classrooms: s.classrooms,
    })),
  }
}

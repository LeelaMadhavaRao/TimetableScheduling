import { GenerateTimetable, type GeneratableSection } from "@/components/generate-timetable"
import { getSupabaseServerClient, requireDepartmentAdmin } from "@/lib/server"

export default async function GeneratePage() {
  const supabase = await getSupabaseServerClient()
  const admin = await requireDepartmentAdmin()
  const departmentId = admin.departmentId

  const [{ data: sections }, { data: publishedJobs }] = await Promise.all([
    supabase
      .from("sections")
      .select("id, name, year_level, student_count, section_subjects(id)")
      .eq("department_id", departmentId)
      .order("year_level")
      .order("name"),
    supabase
      .from("timetable_jobs")
      .select("id, section_ids, published_at")
      .eq("department_id", departmentId)
      .eq("is_published", true),
  ])

  const publishedBySection = new Map<string, string>()
  for (const job of publishedJobs || []) {
    for (const id of job.section_ids || []) publishedBySection.set(id, job.published_at || "")
  }

  const generatable: GeneratableSection[] = (sections || []).map((s) => ({
    id: s.id,
    name: s.name,
    yearLevel: s.year_level,
    studentCount: s.student_count,
    subjectCount: (s.section_subjects as unknown[] | null)?.length || 0,
    publishedAt: publishedBySection.get(s.id) ?? null,
  }))

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl sm:text-3xl font-bold text-white mb-1">Create a timetable</h1>
        <p className="text-slate-300">Choose the classes, press one button, then adjust anything you like in the editor.</p>
      </div>
      <GenerateTimetable sections={generatable} />
    </div>
  )
}

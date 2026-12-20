import { TimetableAssurance, type AssuranceTimetable } from "@/components/assurance/timetable-assurance"
import { getSupabaseServerClient, requireDepartmentAdmin } from "@/lib/server"

export default async function AssurancePage() {
  const supabase = await getSupabaseServerClient()
  const admin = await requireDepartmentAdmin()

  const [{ data: sections }, { data: jobs }, { data: faculty }, { data: rooms }] = await Promise.all([
    supabase.from("sections").select("id, name, year_level").eq("department_id", admin.departmentId).order("year_level").order("name"),
    supabase
      .from("timetable_jobs")
      .select("id, section_ids, is_published, created_at")
      .eq("department_id", admin.departmentId)
      .eq("status", "completed")
      .order("is_published", { ascending: false })
      .order("created_at", { ascending: false })
      .limit(20),
    supabase.from("faculty").select("id, code, name").eq("college_id", admin.collegeId).order("code"),
    supabase.from("classrooms").select("id, name").eq("college_id", admin.collegeId).order("name"),
  ])

  const sectionName = new Map((sections || []).map((s) => [s.id as string, s.name as string]))
  const timetables: AssuranceTimetable[] = (jobs || []).map((j) => ({
    id: j.id,
    published: !!j.is_published,
    label: `${((j.section_ids as string[] | null) || []).map((id) => sectionName.get(id) || "?").join(", ")} (${
      j.is_published ? "published" : `draft, ${new Date(j.created_at).toLocaleDateString("en-IN", { day: "numeric", month: "short" })}`
    })`,
  }))

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl sm:text-3xl font-bold text-white mb-1">Timetable checks</h1>
        <p className="text-slate-300">Find out why a timetable will not fit, what an absence would break, and the smallest repair when it happens</p>
      </div>
      <TimetableAssurance
        sections={(sections || []).map((s) => ({ id: s.id, label: s.name }))}
        timetables={timetables}
        faculty={(faculty || []).map((f) => ({ id: f.id, label: `${f.code} - ${f.name}` }))}
        rooms={(rooms || []).map((r) => ({ id: r.id, label: r.name }))}
      />
    </div>
  )
}

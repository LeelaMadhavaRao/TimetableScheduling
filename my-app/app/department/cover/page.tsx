import { CoverDesk } from "@/components/cover-desk"
import { getSupabaseServerClient, requireDepartmentAdmin } from "@/lib/server"

export default async function CoverPage() {
  const admin = await requireDepartmentAdmin()
  const supabase = await getSupabaseServerClient()
  const [{ data: own }, { data: teaching }] = await Promise.all([
    supabase.from("faculty").select("id, name, code").eq("department_id", admin.departmentId).eq("is_active", true).order("name"),
    supabase.from("section_subjects").select("faculty(id, name, code), sections!inner(department_id)").eq("sections.department_id", admin.departmentId),
  ])
  // Own teachers, plus teachers of other departments who teach this department's classes
  const teachers = new Map((own || []).map((f) => [f.id as string, f as { id: string; name: string; code: string }]))
  for (const t of teaching || []) {
    const f = t.faculty as unknown as { id: string; name: string; code: string } | null
    if (f) teachers.set(f.id, f)
  }
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" })
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl sm:text-3xl font-bold text-white">Cover</h1>
        <p className="text-slate-300">A teacher is away: find someone for each class in a few clicks.</p>
      </div>
      <CoverDesk today={today} teachers={[...teachers.values()].sort((a, b) => a.name.localeCompare(b.name)).map((f) => ({ id: f.id, label: `${f.name} (${f.code})` }))} />
    </div>
  )
}

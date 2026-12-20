import Link from "next/link"
import { CalendarCheck, FilePen, History, Pencil } from "lucide-react"
import { EditorLoader } from "@/components/editor/editor-loader"
import { Button } from "@/components/ui/button"
import { getSupabaseServerClient, requireDepartmentAdmin } from "@/lib/server"

interface JobRow {
  id: string
  section_ids: string[] | null
  is_published: boolean
  published_at: string | null
  created_at: string
  updated_at: string | null
  run_type: string
  metrics: { editor?: object; final?: { hard?: { coveragePercent?: number; totalViolations?: number } } } | null
}

const when = (iso: string) => new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" })

export default async function EditorPage({ searchParams }: { searchParams: Promise<{ job?: string }> }) {
  const { job } = await searchParams
  const admin = await requireDepartmentAdmin()

  if (job) {
    return (
      <div className="space-y-4">
        <h1 className="text-2xl font-bold text-white">Edit timetable</h1>
        <EditorLoader key={job} jobId={job} />
      </div>
    )
  }

  const supabase = await getSupabaseServerClient()
  const [{ data: jobs }, { data: sections }, archived] = await Promise.all([
    supabase
      .from("timetable_jobs")
      .select("id, section_ids, is_published, published_at, created_at, updated_at, run_type, metrics")
      .eq("department_id", admin.departmentId)
      .eq("status", "completed")
      .order("created_at", { ascending: false })
      .limit(40),
    supabase.from("sections").select("id, name").eq("department_id", admin.departmentId),
    // Only ids that can be restored; empty until scripts/025 has been run
    supabase.from("timetable_jobs").select("id").eq("department_id", admin.departmentId).not("archived_slots", "is", null),
  ])
  const names = new Map((sections || []).map((s) => [s.id as string, s.name as string]))
  const restorable = new Set((archived.data || []).map((a) => a.id as string))
  const all = (jobs || []) as JobRow[]
  const published = all.filter((j) => j.is_published)
  const drafts = all.filter((j) => !j.is_published && !j.published_at)
  const replaced = all.filter((j) => !j.is_published && j.published_at && restorable.has(j.id))

  const card = (j: JobRow, action: string) => {
    const list = (j.section_ids || []).map((id) => names.get(id)).filter(Boolean) as string[]
    const hard = j.metrics?.final?.hard
    return (
      <li key={j.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-700 bg-slate-800/60 p-4">
        <div className="min-w-0">
          <p className="font-medium text-white">{list.length > 6 ? `${list.slice(0, 6).join(", ")} and ${list.length - 6} more` : list.join(", ") || "Classes removed since"}</p>
          <p className="text-sm text-slate-400">
            {j.metrics?.editor ? "Edited by hand" : j.run_type === "reschedule" ? "Repair" : "Generated"} · {when(j.published_at || j.updated_at || j.created_at)}
            {hard && (hard.totalViolations ? ` · ${hard.totalViolations} to fix` : " · no rule broken")}
          </p>
        </div>
        <Button asChild size="sm"><Link href={`/department/editor?job=${j.id}`}><Pencil />{action}</Link></Button>
      </li>
    )
  }
  const group = (title: string, note: string, Icon: typeof History, rows: JobRow[], action: string) =>
    rows.length > 0 && (
      <section>
        <h2 className="flex items-center gap-2 font-semibold text-white"><Icon className="size-4 text-blue-400" />{title}</h2>
        <p className="mb-3 text-sm text-slate-400">{note}</p>
        <ul className="space-y-2">{rows.map((j) => card(j, action))}</ul>
      </section>
    )

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl sm:text-3xl font-bold text-white">Edit a timetable</h1>
        <p className="text-slate-300">Drag classes, swap them, change teachers and rooms. The editor only offers moves that break no rule.</p>
      </div>
      {all.length === 0 ? (
        <div className="rounded-lg border border-dashed border-slate-600 p-8 text-center text-slate-300">
          <p className="mb-4">There is no timetable yet.</p>
          <Button asChild><Link href="/department/generate">Create one</Link></Button>
        </div>
      ) : (
        <>
          {group("Published", "What teachers and students see now. Editing starts a draft; nothing changes for them until you publish it.", CalendarCheck, published, "Edit")}
          {group("Drafts", "Not visible to anyone else.", FilePen, drafts, "Open")}
          {group("Earlier published versions", "Open one to bring it back as a new draft.", History, replaced, "Restore")}
        </>
      )}
    </div>
  )
}

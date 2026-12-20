import Link from "next/link"
import { ArrowRight, Check, Eye, FileSpreadsheet, Pencil, ShieldCheck, UserCheck, Wand2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { getSupabaseServerClient, requireDepartmentAdmin } from "@/lib/server"

const when = (iso: string) => new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" })
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

export default async function DepartmentHomePage() {
  const supabase = await getSupabaseServerClient()
  const admin = await requireDepartmentAdmin()

  const [teachers, subjects, sections, jobs, publishedJobs] = await Promise.all([
    supabase.from("faculty").select("id", { count: "exact", head: true }).eq("college_id", admin.collegeId),
    supabase.from("subjects").select("*", { count: "exact", head: true }).eq("department_id", admin.departmentId),
    supabase.from("sections").select("id, name, section_subjects(id)").eq("department_id", admin.departmentId).order("name"),
    supabase
      .from("timetable_jobs")
      .select("id, status, message, run_type, is_published, published_at, created_at, section_ids")
      .eq("department_id", admin.departmentId)
      .order("created_at", { ascending: false })
      .limit(6),
    supabase.from("timetable_jobs").select("section_ids").eq("department_id", admin.departmentId).eq("is_published", true),
  ])

  const classes = (sections.data || []) as { id: string; name: string; section_subjects: { id: string }[] | null }[]
  const empty = classes.filter((s) => !s.section_subjects?.length)
  const published = new Set((publishedJobs.data || []).flatMap((j) => (j.section_ids || []) as string[]))
  const live = classes.filter((s) => published.has(s.id))
  const recent = jobs.data || []
  // The draft to continue with: the newest one that is later than what is published, or that
  // covers a class which has no published timetable yet
  const waiting = classes.filter((s) => !published.has(s.id))
  const firstPublished = recent.findIndex((j) => j.is_published)
  const draft = recent.find((j, i) => j.status === "completed" && !j.is_published && !j.published_at && (firstPublished === -1 || i < firstPublished || waiting.some((s) => j.section_ids?.includes(s.id))))
  const noTimetable = waiting.filter((s) => !draft?.section_ids?.includes(s.id))

  const setUp = classes.length > 0 && empty.length === 0
  const steps = [
    {
      done: setUp,
      title: "Add your classes and subjects",
      text: classes.length === 0 ? "Import one Excel sheet, or add them by hand." : empty.length > 0 ? `${empty.map((s) => s.name).slice(0, 4).join(", ")}${empty.length > 4 ? ` and ${empty.length - 4} more` : ""} ${empty.length === 1 ? "has" : "have"} no subjects yet.` : `${plural(classes.length, "class", "classes")} and ${plural(subjects.count || 0, "subject")} are ready.`,
      href: "/department/import",
      action: "Import from Excel",
      other: { href: "/department/sections", label: "Add by hand" },
    },
    {
      done: setUp && noTimetable.length === 0,
      title: "Create the timetable",
      text: setUp && noTimetable.length > 0 && noTimetable.length < classes.length ? `${noTimetable.map((s) => s.name).slice(0, 4).join(", ")}${noTimetable.length > 4 ? ` and ${noTimetable.length - 4} more` : ""} ${noTimetable.length === 1 ? "has" : "have"} no timetable yet.` : "Choose the classes and press one button.",
      href: "/department/generate",
      action: "Create timetable",
    },
    {
      done: !!draft?.message?.startsWith("Edited by hand") || (live.length > 0 && live.length === classes.length),
      title: "Adjust it",
      text: "Drag classes to new times. Only moves that break no rule are offered.",
      href: draft ? `/department/editor?job=${draft.id}` : "/department/editor",
      action: "Open the editor",
    },
    {
      done: classes.length > 0 && live.length === classes.length,
      title: "Publish and share",
      text: live.length === 0 ? "Teachers see it in their portal, students through a link." : `${live.length} of ${plural(classes.length, "class", "classes")} published.`,
      href: draft ? `/department/editor?job=${draft.id}` : "/timetable",
      action: draft ? "Review and publish" : "Share or print",
    },
  ]
  const next = steps.findIndex((s) => !s.done)

  const checklist = (
    <ol className="space-y-3">
      {steps.map((s, i) => (
        <li key={s.title} aria-current={i === next ? "step" : undefined} className={`flex flex-wrap items-center gap-4 rounded-lg border p-4 ${i === next ? "border-blue-400 bg-blue-500/15" : "border-slate-700 bg-slate-800/50"}`}>
          <span className={`flex size-9 shrink-0 items-center justify-center rounded-full font-semibold text-white ${s.done ? "bg-emerald-600" : i === next ? "bg-blue-600" : "bg-slate-700"}`}>{s.done ? <Check className="size-5" aria-label="Done" /> : i + 1}</span>
          <div className="min-w-56 flex-1">
            <h2 className="font-semibold text-white">{s.title}</h2>
            <p className="text-sm text-slate-300">{s.text}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            {s.other && i === next && <Button asChild variant="outline"><Link href={s.other.href}>{s.other.label}</Link></Button>}
            <Button asChild variant={i === next ? "default" : "outline"}><Link href={s.href}>{s.action}{i === next && <ArrowRight />}</Link></Button>
          </div>
        </li>
      ))}
    </ol>
  )
  // Once everything is published this comes first: it is what people return for
  const dayToDay = (
    <section>
      <h2 className="mb-3 font-semibold text-white">Day to day</h2>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {[
          { href: "/department/cover", label: "A teacher is away", text: "Find cover for today", icon: UserCheck },
          { href: "/department/editor", label: "Change a class", text: "Move, swap or lock", icon: Pencil },
          { href: "/department/assurance", label: "Check or repair", text: "Weak points, long absences", icon: ShieldCheck },
          { href: "/timetable", label: "Share or print", text: "Link, Excel, PDF, calendar", icon: Eye },
        ].map(({ href, label, text, icon: Icon }) => (
          <Link key={href} href={href} className="flex items-start gap-3 rounded-lg border border-slate-700 bg-slate-800/50 p-4 hover:border-blue-400">
            <Icon className="mt-0.5 size-5 shrink-0 text-blue-400" />
            <span><span className="block font-medium text-white">{label}</span><span className="text-sm text-slate-400">{text}</span></span>
          </Link>
        ))}
      </div>
    </section>
  )

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-3xl font-bold text-white mb-1">{admin.departmentName || "Department"}</h1>
        <p className="text-slate-300">{next === -1 ? "Everything is published. Use the shortcuts below for day-to-day changes." : `Next: ${steps[next].title.toLowerCase()}`}</p>
      </div>

      {teachers.count === 0 && (
        <p className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-4 text-amber-100">Your college has no teachers yet. Ask the college administrator to add them first.</p>
      )}

      {next === -1 ? <>{dayToDay}{checklist}</> : <>{checklist}{dayToDay}</>}

      {recent.length > 0 && (
        <section>
          <h2 className="mb-3 font-semibold text-white">Recent timetables</h2>
          <ul className="divide-y divide-slate-700 rounded-lg border border-slate-700 bg-slate-800/50">
            {recent.map((j) => {
              const Icon = j.message === "Edited by hand" ? Pencil : j.run_type === "reschedule" ? ShieldCheck : Wand2
              return (
                <li key={j.id} className="flex flex-wrap items-center justify-between gap-3 p-3">
                  <span className="flex items-center gap-3 text-sm">
                    <Icon className="size-4 text-slate-400" />
                    <span className="text-white">{j.message === "Edited by hand" ? "Edited by hand" : j.run_type === "reschedule" ? "Repair" : "Generated"}, {plural(j.section_ids?.length || 0, "class", "classes")}</span>
                    <span className="text-slate-400">{when(j.created_at)}</span>
                    {j.is_published && <span className="text-emerald-300">Published</span>}
                    {j.status === "failed" && <span className="text-red-300">Failed</span>}
                  </span>
                  {j.status === "completed" && <Button asChild size="sm" variant="outline"><Link href={`/department/editor?job=${j.id}`}>Open</Link></Button>}
                </li>
              )
            })}
          </ul>
        </section>
      )}

      {setUp && <p className="text-sm text-slate-400">Teaching changed? <Link href="/department/import" className="inline-flex items-center gap-1 text-blue-300 underline-offset-4 hover:underline"><FileSpreadsheet className="size-4" />Import the sheet again</Link>. Only the differences are written.</p>}
    </div>
  )
}

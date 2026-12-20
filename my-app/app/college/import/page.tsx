import Link from "next/link"
import { ImportWizard } from "@/components/import-wizard"
import { requireCollegeAdminId } from "@/lib/server"

export default async function CollegeImportPage({ searchParams }: { searchParams: Promise<{ what?: string }> }) {
  await requireCollegeAdminId()
  const kind = (await searchParams).what === "rooms" ? "rooms" : "teachers"
  const tab = (id: "teachers" | "rooms", label: string) => (
    <Link href={`/college/import?what=${id}`} aria-current={kind === id ? "page" : undefined} className={`rounded-md px-4 py-1.5 text-sm ${kind === id ? "bg-blue-600 text-white" : "text-slate-300 hover:text-white"}`}>{label}</Link>
  )
  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div>
        <h1 className="text-2xl sm:text-3xl font-bold text-white">Import from a spreadsheet</h1>
        <p className="text-slate-300">Add or update many teachers or rooms at once.</p>
      </div>
      <nav aria-label="What to import" className="inline-flex rounded-lg border border-slate-600 bg-slate-800 p-0.5">{tab("teachers", "Teachers")}{tab("rooms", "Rooms")}</nav>
      <ImportWizard key={kind} kind={kind} next={kind === "teachers" ? { href: "/college/faculty", label: "See the teachers" } : { href: "/college/classrooms", label: "See the rooms" }} />
    </div>
  )
}

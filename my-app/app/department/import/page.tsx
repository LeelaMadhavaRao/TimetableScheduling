import { ImportWizard } from "@/components/import-wizard"
import { requireDepartmentAdmin } from "@/lib/server"

export default async function ImportPlanPage() {
  await requireDepartmentAdmin()
  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div>
        <h1 className="text-2xl sm:text-3xl font-bold text-white">Import your teaching plan</h1>
        <p className="text-slate-300">One sheet sets up your classes, subjects and who teaches what.</p>
      </div>
      <ImportWizard kind="plan" next={{ href: "/department/generate", label: "Create the timetable" }} />
    </div>
  )
}

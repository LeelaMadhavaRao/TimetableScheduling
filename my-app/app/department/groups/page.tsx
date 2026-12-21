import { GroupManager } from "@/components/groups/group-manager"
import { requireDepartmentAdmin } from "@/lib/server"

export default async function GroupsPage() {
  await requireDepartmentAdmin()
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl sm:text-3xl font-bold text-white">Groups</h1>
        <p className="text-slate-300">Lab batches and classes taught together. They are placed first when you create a timetable and always move as one.</p>
      </div>
      <GroupManager />
    </div>
  )
}

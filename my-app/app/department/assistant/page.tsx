import { AssistantChat } from "@/components/assistant-chat"
import { requireDepartmentAdmin } from "@/lib/server"

export default async function AssistantPage() {
  await requireDepartmentAdmin()
  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl sm:text-3xl font-bold text-white">Assistant</h1>
        <p className="text-slate-300">Ask about your timetable, find out why something does not fit, and prepare changes. Nothing changes until you press Apply.</p>
      </div>
      <AssistantChat />
    </div>
  )
}

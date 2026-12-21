import { WeekForm } from "@/components/week-form"
import { getServiceClient, requireCollegeAdminId } from "@/lib/server"
import { loadWeek } from "@/supabase/functions/_shared/supabase-context"

export default async function TimingsPage() {
  const collegeId = await requireCollegeAdminId()
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl sm:text-3xl font-bold text-white">Timings and rules</h1>
        <p className="text-slate-300">Your working days, periods, breaks and limits. Every department, editor, print-out and calendar uses them.</p>
      </div>
      <WeekForm saved={await loadWeek(getServiceClient(), collegeId)} />
    </div>
  )
}

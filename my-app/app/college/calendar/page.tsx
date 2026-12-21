import { CalendarForm } from "@/components/calendar-form"
import { loadDays } from "@/lib/college-server"
import { getServiceClient, requireCollegeAdminId } from "@/lib/server"

export default async function CalendarPage() {
  const collegeId = await requireCollegeAdminId()
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl sm:text-3xl font-bold text-white">Calendar</h1>
        <p className="text-slate-300">On holidays and exam days there are no classes: nobody needs cover, and calendars on phones leave those dates out.</p>
      </div>
      <CalendarForm initial={await loadDays(getServiceClient(), collegeId)} today={new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" })} />
    </div>
  )
}

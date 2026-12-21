import { ExamDesk } from "@/components/exams/exam-desk"
import { requireDepartmentAdmin } from "@/lib/server"

export default async function ExamsPage() {
  await requireDepartmentAdmin()
  return (
    <div className="space-y-6 print:space-y-2">
      <div className="print:hidden">
        <h1 className="text-2xl sm:text-3xl font-bold text-white">Exams</h1>
        <p className="text-slate-300">Choose the dates and the classes. Days, rooms, seating and invigilators are planned for you.</p>
      </div>
      <ExamDesk today={new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" })} />
    </div>
  )
}

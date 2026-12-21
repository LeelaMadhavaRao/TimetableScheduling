import { ExamTables } from "@/components/exams/exam-tables"
import { TimetableViewer } from "@/components/timetable-viewer"
import { DAY_KINDS, type CollegeDay } from "@/lib/college-days"
import { readable, type ExamPlan } from "@/lib/exams"
import type { By, PrintableSlot } from "@/lib/timetable-export"
import type { Week } from "@/supabase/functions/_shared/week"

interface Props {
  slots: PrintableSlot[]
  token: string
  week: Week
  days: CollegeDay[]
  initial?: { by: By; id: string }
  exams: { id: string; name: string; plan: ExamPlan }[]
  today: string
}

/** The shared timetable: coming holidays, the week, and published exams */
export function SharedWeek({ slots, token, week, days, initial, exams, today }: Props) {
  const coming = days.filter((d) => d.to_date >= today).slice(0, 4)
  return (
    <div className="space-y-5">
      {coming.length > 0 && (
        <p className="text-sm text-slate-300 print:hidden">
          Coming up: {coming.map((d) => `${d.name} (${DAY_KINDS[d.kind].label.toLowerCase()}), ${readable(d.from_date)}${d.to_date > d.from_date ? ` to ${readable(d.to_date)}` : ""}`).join(" · ")}
        </p>
      )}
      <TimetableViewer slots={slots} shareToken={token} week={week} days={days} initial={initial} />
      {exams.map((e) => <div key={e.id} className="rounded-lg border border-slate-700 bg-slate-900/60 p-4 print:break-before-page print:border-0 print:bg-white"><ExamTables plan={e.plan} title={e.name} /></div>)}
    </div>
  )
}

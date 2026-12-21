import type { CollegeDay } from "@/lib/college-days"
import { needsMigration, type getServiceClient } from "@/lib/server"
import { selectAll } from "@/supabase/functions/_shared/supabase-context"

export const SETUP_027 = "This needs a one-time database update. Run scripts/027_timings_groups_calendar_exams.sql in the Supabase SQL editor."

/** Holidays, exam days and events of a college, earliest first */
export async function loadDays(db: ReturnType<typeof getServiceClient>, collegeId: string): Promise<CollegeDay[]> {
  const { data, error } = await selectAll(() => db.from("college_days").select("id, kind, name, from_date, to_date").eq("college_id", collegeId).order("from_date").order("id"))
  if (error && !needsMigration(error)) throw new Error(error.message)
  return error ? [] : data
}

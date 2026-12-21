import { NextRequest, NextResponse } from "next/server"
import { SETUP_027 } from "@/lib/college-server"
import { getCurrentCollegeAdminId, getServiceClient, needsMigration } from "@/lib/server"
import { selectAll } from "@/supabase/functions/_shared/supabase-context"
import { calendarProblem, parseWeek } from "@/supabase/functions/_shared/week"

const fail = (message: string, status: number) => NextResponse.json({ success: false, message }, { status })

/** Saves the college's timings and rules. Says which published classes no longer fit them. */
export async function PUT(request: NextRequest) {
  try {
    const collegeId = await getCurrentCollegeAdminId()
    if (!collegeId) return fail("Only the college administrator can change timings", 403)
    const parsed = parseWeek((await request.json())?.week)
    if ("message" in parsed) return fail(parsed.message, 400)
    const db = getServiceClient()
    const { error } = await db.from("college_settings").upsert({ college_id: collegeId, week: parsed.week, updated_at: new Date().toISOString() })
    if (error) return needsMigration(error) ? fail(SETUP_027, 503) : fail(error.message, 500)

    const [rows, sections] = await Promise.all([
      selectAll(() => db.from("committed_timetable").select("id, section_id, day_of_week, start_period, end_period").eq("college_id", collegeId).order("id")),
      selectAll(() => db.from("sections").select("id, name, year_level").eq("college_id", collegeId).order("id")),
    ])
    const section = new Map(sections.data.map((s) => [s.id as string, s]))
    const hit = new Set<string>()
    for (const r of rows.data) {
      const s = section.get(r.section_id)
      if (s && calendarProblem(parsed.week, r.day_of_week, r.start_period, r.end_period, s.year_level)) hit.add(s.name)
    }
    return NextResponse.json({ success: true, week: parsed.week, affected: [...hit].sort() })
  } catch (error) {
    console.error("Settings error:", error)
    return fail("The timings could not be saved", 500)
  }
}

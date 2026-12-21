import { NextRequest, NextResponse } from "next/server"
import { getRequestSession } from "@/lib/api-session"
import type { ExamPlan } from "@/lib/exams"
import { getServiceClient, needsMigration } from "@/lib/server"

// A teacher's own invigilation duties in published exams

export async function GET(request: NextRequest) {
  try {
    const session = await getRequestSession(request, ["faculty"])
    if (!session) return NextResponse.json({ success: false, message: "Please sign in again" }, { status: 403 })
    const db = getServiceClient()
    const { data: me } = await db.from("faculty").select("college_id").eq("id", session.userId).maybeSingle()
    const { data, error } = await db.from("exam_timetables").select("id, name, plan").eq("college_id", me?.college_id ?? "").eq("is_published", true)
    if (error) {
      if (needsMigration(error)) return NextResponse.json({ success: true, duties: [] })
      throw error
    }
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" })
    const duties = (data as { id: string; name: string; plan: ExamPlan }[]).flatMap((e) =>
      e.plan.sittings
        .filter((s) => s.date >= today)
        .flatMap((s) =>
          s.rooms
            .filter((r) => r.invigilators.some((i) => i.id === session.userId))
            .map((r) => ({
              id: `${e.id}|${s.date}|${s.session}`, exam: e.name, date: s.date, ...e.plan.sessions[s.session], session: e.plan.sessions[s.session].name, room: r.name,
              classes: [...new Set(r.seats.map((x) => x.section))].join(", "), students: r.seats.reduce((n, x) => n + x.count, 0),
              together: r.invigilators.filter((i) => i.id !== session.userId).map((i) => i.name).join(", "),
            })),
        ),
    )
    return NextResponse.json({ success: true, duties: duties.sort((a, b) => a.date.localeCompare(b.date) || a.start.localeCompare(b.start)) })
  } catch (error) {
    console.error("Exam duties error:", error)
    return NextResponse.json({ success: false, message: "Exam duties could not be loaded" }, { status: 500 })
  }
}

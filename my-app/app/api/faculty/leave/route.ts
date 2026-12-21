import { NextRequest, NextResponse } from "next/server"
import { getRequestSession } from "@/lib/api-session"
import { isIsoDate } from "@/lib/cover"
import { getServiceClient, needsMigration } from "@/lib/server"

// A teacher's own leave requests and the classes they have been asked to cover

const fail = (message: string, status: number) => NextResponse.json({ success: false, message }, { status })

/** Today in India, where the colleges are, whatever the server's time zone */
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" })

async function context(request: NextRequest) {
  const session = await getRequestSession(request, ["faculty"])
  return session ? { id: session.userId, db: getServiceClient() } : null
}

const failure = (error: unknown) => {
  // Before scripts/025 is run the teacher simply sees no leave section
  if (needsMigration(error as { code?: string; message: string })) return NextResponse.json({ success: true, enabled: false, leaves: [], covers: [] })
  console.error("Leave error:", error)
  return fail("Leave could not be loaded", 500)
}

export async function GET(request: NextRequest) {
  try {
    const me = await context(request)
    if (!me) return fail("Please sign in again", 403)
    const [leaves, covers] = await Promise.all([
      me.db.from("faculty_leaves").select("id, from_date, to_date, start_period, end_period, reason, status").eq("faculty_id", me.id).gte("to_date", today()).order("from_date"),
      me.db
        .from("cover_assignments")
        .select("id, cover_date, start_period, end_period, sections(name), subjects(name), classrooms(name)")
        .eq("cover_faculty_id", me.id)
        .gte("cover_date", today())
        .order("cover_date")
        .order("start_period"),
    ])
    if (leaves.error) throw leaves.error
    if (covers.error) throw covers.error
    return NextResponse.json({ success: true, enabled: true, leaves: leaves.data, covers: covers.data })
  } catch (error) {
    return failure(error)
  }
}

export async function POST(request: NextRequest) {
  try {
    const me = await context(request)
    if (!me) return fail("Please sign in again", 403)
    const { from, to, startPeriod = null, endPeriod = null, reason } = await request.json()
    if (!isIsoDate(from) || !isIsoDate(to) || to < from) return fail("Choose a first and last day", 400)
    if (from < today()) return fail("Leave cannot start in the past", 400)
    const whole = startPeriod === null && endPeriod === null
    if (!whole && !([startPeriod, endPeriod].every((p) => Number.isInteger(p) && p >= 1 && p <= 12) && startPeriod <= endPeriod)) return fail("Choose valid periods", 400)
    const { data: faculty } = await me.db.from("faculty").select("college_id").eq("id", me.id).maybeSingle()
    if (!faculty?.college_id) return fail("Your account is not linked to a college", 409)
    const { error } = await me.db.from("faculty_leaves").insert({
      college_id: faculty.college_id, faculty_id: me.id, from_date: from, to_date: to, start_period: startPeriod, end_period: endPeriod,
      reason: String(reason || "").slice(0, 300) || null, status: "pending",
    })
    if (error) throw error
    return NextResponse.json({ success: true, message: "Request sent to your department" })
  } catch (error) {
    if (needsMigration(error as { message: string })) return fail("Leave requests are not switched on yet", 503)
    return failure(error)
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const me = await context(request)
    if (!me) return fail("Please sign in again", 403)
    const { error } = await me.db.from("faculty_leaves").delete().eq("id", request.nextUrl.searchParams.get("id") || "").eq("faculty_id", me.id).eq("status", "pending")
    if (error) throw error
    return NextResponse.json({ success: true, message: "Request withdrawn" })
  } catch (error) {
    return failure(error)
  }
}

import { NextRequest, NextResponse } from "next/server"
import { readDay } from "@/lib/college-days"
import { loadDays, SETUP_027 } from "@/lib/college-server"
import { getCurrentCollegeAdminId, getServiceClient, needsMigration } from "@/lib/server"

// Holidays, exam days and events. Everyone in the college reads them; only its administrator writes.

const fail = (message: string, status: number) => NextResponse.json({ success: false, message }, { status })
const failure = (error: unknown) => {
  if (needsMigration(error as { code?: string; message: string })) return fail(SETUP_027, 503)
  console.error("Calendar error:", error)
  return fail("The calendar could not be changed", 500)
}

export async function POST(request: NextRequest) {
  try {
    const collegeId = await getCurrentCollegeAdminId()
    if (!collegeId) return fail("Only the college administrator can change the calendar", 403)
    const list = (await request.json())?.days
    if (!Array.isArray(list) || list.length === 0 || list.length > 100) return fail("Add 1 to 100 days at a time", 400)
    const rows = []
    for (const x of list) {
      const read = readDay(x)
      if ("message" in read) return fail(read.message, 400)
      rows.push({ ...read.day, college_id: collegeId })
    }
    const db = getServiceClient()
    const have = new Set((await loadDays(db, collegeId)).map((d) => `${d.kind}|${d.name}|${d.from_date}`))
    const fresh = rows.filter((r) => !have.has(`${r.kind}|${r.name}|${r.from_date}`))
    if (fresh.length > 0) {
      const { error } = await db.from("college_days").insert(fresh)
      if (error) throw error
    }
    return NextResponse.json({ success: true, added: fresh.length, days: await loadDays(db, collegeId) })
  } catch (error) {
    return failure(error)
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const collegeId = await getCurrentCollegeAdminId()
    if (!collegeId) return fail("Only the college administrator can change the calendar", 403)
    const db = getServiceClient()
    const { error } = await db.from("college_days").delete().eq("id", request.nextUrl.searchParams.get("id") || "").eq("college_id", collegeId)
    if (error) throw error
    return NextResponse.json({ success: true, days: await loadDays(db, collegeId) })
  } catch (error) {
    return failure(error)
  }
}

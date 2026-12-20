import { NextRequest, NextResponse } from "next/server"
import { generateSessionToken } from "@/lib/api-session"
import { getCurrentDepartmentAdmin, getServiceClient, needsMigration } from "@/lib/server"

// The department's read-only link. Turning it off, or asking for a new one, makes the old
// address stop working at once.

const fail = (message: string, status: number, extra: object = {}) => NextResponse.json({ success: false, message, ...extra }, { status })
const failure = (error: unknown) => {
  if (needsMigration(error as { code?: string; message: string })) {
    return fail("Shared links need a one-time database update. Run scripts/025_editor_cover_sharing.sql in the Supabase SQL editor.", 503, { needsSetup: true })
  }
  console.error("Share error:", error)
  return fail("The link could not be changed", 500)
}

export async function GET() {
  try {
    const admin = await getCurrentDepartmentAdmin()
    if (!admin) return fail("Only department administrators can share timetables", 403)
    const { data, error } = await getServiceClient().from("timetable_shares").select("token").eq("department_id", admin.departmentId).maybeSingle()
    if (error) throw error
    return NextResponse.json({ success: true, token: data?.token ?? null })
  } catch (error) {
    return failure(error)
  }
}

export async function POST(request: NextRequest) {
  try {
    const admin = await getCurrentDepartmentAdmin()
    if (!admin) return fail("Only department administrators can share timetables", 403)
    const { enabled } = await request.json()
    const db = getServiceClient()
    if (enabled === false) {
      const { error } = await db.from("timetable_shares").delete().eq("department_id", admin.departmentId)
      if (error) throw error
      return NextResponse.json({ success: true, token: null })
    }
    const token = generateSessionToken().slice(0, 32)
    const { error } = await db
      .from("timetable_shares")
      .upsert({ department_id: admin.departmentId, college_id: admin.collegeId, token, created_by: admin.id, created_at: new Date().toISOString() }, { onConflict: "department_id" })
    if (error) throw error
    return NextResponse.json({ success: true, token })
  } catch (error) {
    return failure(error)
  }
}

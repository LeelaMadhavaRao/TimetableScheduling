import { NextRequest, NextResponse } from "next/server"
import { getRequestSession } from "@/lib/api-session"
import { getServiceClient } from "@/lib/server"

// College administrators: list and delete (creating and updating have their own routes)

const forbidden = () => NextResponse.json({ success: false, message: "Only system administrators can manage colleges" }, { status: 403 })

export async function GET(request: NextRequest) {
  if (!(await getRequestSession(request, ["admin"]))) return forbidden()
  const { data, error } = await getServiceClient()
    .from("timetable_administrators")
    .select("id, username, name, email, phone, institution_name, is_active, created_by, last_login, created_at")
    .order("created_at", { ascending: false })
  if (error) return NextResponse.json({ success: false, message: error.message }, { status: 500 })
  return NextResponse.json({ success: true, data })
}

/** Deletes the college with all its departments, teachers, rooms and timetables */
export async function DELETE(request: NextRequest) {
  if (!(await getRequestSession(request, ["admin"]))) return forbidden()
  const id = request.nextUrl.searchParams.get("id")
  if (!id) return NextResponse.json({ success: false, message: "Administrator ID is required" }, { status: 400 })
  const db = getServiceClient()
  const members = await Promise.all([
    db.from("department_admins").select("id").eq("college_id", id),
    db.from("faculty").select("id").eq("college_id", id),
  ])
  const { data, error } = await db.from("timetable_administrators").delete().eq("id", id).select("id")
  if (error) return NextResponse.json({ success: false, message: error.message }, { status: 500 })
  if (!data?.length) return NextResponse.json({ success: false, message: "Administrator not found" }, { status: 404 })
  const users = [id, ...members.flatMap((m) => (m.data || []).map((x) => x.id as string))]
  for (let i = 0; i < users.length; i += 100) await db.from("user_sessions").delete().in("user_id", users.slice(i, i + 100))
  return NextResponse.json({ success: true, message: "Deleted successfully" })
}

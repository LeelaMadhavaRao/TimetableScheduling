import { NextRequest, NextResponse } from "next/server"
import { sessionToken } from "@/lib/api-session"
import { getServiceClient } from "@/lib/server"
import type { UserRole } from "@/lib/auth"

// The signed-in user of the current session (GET), and signing out (DELETE)

const ACCOUNTS: Record<UserRole, { table: string; columns: string }> = {
  admin: { table: "admin_users", columns: "id, username, name, email, is_active" },
  college_admin: { table: "timetable_administrators", columns: "id, username, name, email, phone, institution_name, is_active" },
  department_admin: { table: "department_admins", columns: "id, username, name, email, phone, department_id, college_id, is_active, departments(name, code), timetable_administrators(institution_name)" },
  faculty: { table: "faculty", columns: "id, code, name, is_active" },
}

export async function GET(request: NextRequest) {
  const invalid = NextResponse.json({ success: false, message: "Invalid or expired session" }, { status: 401 })
  const token = sessionToken(request)
  if (!token) return invalid
  try {
    const db = getServiceClient()
    const { data: session, error } = await db
      .from("user_sessions")
      .select("id, user_id, user_type, session_token, expires_at")
      .eq("session_token", token)
      .gt("expires_at", new Date().toISOString())
      .maybeSingle()
    if (error) throw error
    const account = session && ACCOUNTS[session.user_type as UserRole]
    if (!session || !account) return invalid
    const { data: user, error: userError } = await db.from(account.table).select(account.columns).eq("id", session.user_id).eq("is_active", true).maybeSingle()
    if (userError) throw userError
    if (!user) return invalid
    return NextResponse.json({ success: true, message: "Session valid", user, session, role: session.user_type })
  } catch (error) {
    console.error("Session check error:", error)
    return NextResponse.json({ success: false, message: "The session could not be checked" }, { status: 503 })
  }
}

export async function DELETE(request: NextRequest) {
  const token = sessionToken(request)
  if (token) {
    const { error } = await getServiceClient().from("user_sessions").delete().eq("session_token", token)
    if (error) return NextResponse.json({ success: false }, { status: 500 })
  }
  return NextResponse.json({ success: true })
}

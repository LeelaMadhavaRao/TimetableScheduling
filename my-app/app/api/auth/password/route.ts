import { NextRequest, NextResponse } from "next/server"
import { getRequestSession, sessionToken } from "@/lib/api-session"
import { getServiceClient } from "@/lib/server"
import { MIN_PASSWORD } from "@/lib/auth"

const TABLES = { admin: "admin_users", college_admin: "timetable_administrators", department_admin: "department_admins" } as const

/** Change your own password. Signs out every other device of the account. */
export async function POST(request: NextRequest) {
  const fail = (message: string, status: number) => NextResponse.json({ success: false, message }, { status })
  try {
    const session = await getRequestSession(request, ["admin", "college_admin", "department_admin"])
    if (!session) return fail("Please sign in again", 401)
    const { current, next } = await request.json().catch(() => ({}))
    if (typeof current !== "string" || typeof next !== "string" || !current) return fail("Enter your current and new password", 400)
    if (next.length < MIN_PASSWORD) return fail(`The new password needs at least ${MIN_PASSWORD} characters`, 400)
    if (next === current) return fail("The new password is the same as the current one", 400)

    const db = getServiceClient()
    const table = TABLES[session.role as keyof typeof TABLES]
    const { data: account, error } = await db.from(table).select("password_hash").eq("id", session.userId).eq("is_active", true).maybeSingle()
    if (error) throw error
    if (!account) return fail("Please sign in again", 401)
    const { data: valid, error: verifyError } = await db.rpc("verify_password", { stored_hash: account.password_hash, input_password: current })
    if (verifyError) throw verifyError
    if (!valid) return fail("The current password is not right", 400)

    const { data: hash, error: hashError } = await db.rpc("hash_password", { input_password: next })
    if (hashError || !hash) throw hashError
    const { error: updateError } = await db.from(table).update({ password_hash: hash }).eq("id", session.userId)
    if (updateError) throw updateError
    await db.from("user_sessions").delete().eq("user_id", session.userId).neq("session_token", sessionToken(request)!)
    return NextResponse.json({ success: true, message: "Password changed. Other devices were signed out." })
  } catch (error) {
    console.error("Password change error:", error)
    return fail("The password could not be changed. Please try again.", 500)
  }
}

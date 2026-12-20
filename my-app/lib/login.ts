import { NextResponse, type NextRequest } from "next/server"
import { generateSessionToken } from "@/lib/api-session"
import { getServiceClient } from "@/lib/server"
import type { UserRole } from "@/lib/auth"

// Shared by the four sign-in routes. Server only: it reads password hashes, which the browser
// cannot (see scripts/026).

const SESSION_HOURS = 24
const MAX_FAILURES = 10
const WINDOW_MS = 15 * 60_000
// Per server process. It slows down guessing; it is not a substitute for strong passwords.
const failures = new Map<string, { count: number; until: number }>()

const fail = (message: string, status: number) => NextResponse.json({ success: false, message }, { status })
const WRONG = { password: "Invalid username or password", phone: "Invalid faculty code or phone number" }

const TABLES = {
  admin: { table: "admin_users", columns: "id, username, name, email, is_active, password_hash" },
  college_admin: { table: "timetable_administrators", columns: "id, username, name, email, phone, institution_name, is_active, password_hash" },
  department_admin: { table: "department_admins", columns: "id, username, name, email, phone, department_id, college_id, is_active, password_hash" },
  faculty: { table: "faculty", columns: "id, code, name, phone, college_id, is_active" },
} as const

interface Account {
  id: string
  password_hash?: string
  phone?: string | null
  college_id?: string | null
  [column: string]: unknown
}

export async function signIn(request: NextRequest, role: UserRole) {
  try {
    const body = await request.json().catch(() => ({}))
    const isFaculty = role === "faculty"
    const name = String((isFaculty ? body.code : body.username) ?? "").trim()
    // Phone numbers are compared without spaces and dashes
    const secret = isFaculty ? String(body.phone ?? "").replace(/[\s-]/g, "") : String(body.password ?? "")
    if (!name || !secret) return fail(isFaculty ? "Faculty code and phone are required" : "Username and password are required", 400)

    const address = request.headers.get("x-forwarded-for")?.split(",")[0].trim() || "local"
    const key = `${role}|${name.toLowerCase()}|${address}`
    const now = Date.now()
    const seen = failures.get(key)
    if (seen && seen.until > now && seen.count >= MAX_FAILURES) {
      return fail(`Too many attempts. Try again in ${Math.ceil((seen.until - now) / 60_000)} minutes.`, 429)
    }
    const refuse = () => {
      if (failures.size > 5000) for (const [k, v] of failures) if (v.until <= now) failures.delete(k)
      failures.set(key, { count: seen && seen.until > now ? seen.count + 1 : 1, until: now + WINDOW_MS })
      return fail(WRONG[isFaculty ? "phone" : "password"], 401)
    }

    const db = getServiceClient()
    const { table, columns } = TABLES[role]
    const { data, error } = await db.from(table).select(columns).eq(isFaculty ? "code" : "username", isFaculty ? name.toUpperCase() : name).eq("is_active", true).maybeSingle()
    if (error) throw error
    const account = data as unknown as Account | null
    if (!account) return refuse()

    if (isFaculty) {
      if ((account.phone ?? "").replace(/[\s-]/g, "") !== secret) return refuse()
    } else {
      const { data: valid, error: verifyError } = await db.rpc("verify_password", { stored_hash: account.password_hash, input_password: secret })
      if (verifyError) throw verifyError
      if (!valid) return refuse()
    }
    failures.delete(key)

    // A deactivated college disables its department and teacher accounts too
    if (account.college_id && (role === "department_admin" || isFaculty)) {
      const { data: college } = await db.from("timetable_administrators").select("is_active").eq("id", account.college_id).maybeSingle()
      if (!college?.is_active) return fail("Your college account is inactive. Contact your college administrator.", 403)
    }

    const { data: session, error: sessionError } = await db
      .from("user_sessions")
      .insert({ user_id: account.id, user_type: role, session_token: generateSessionToken(), expires_at: new Date(now + SESSION_HOURS * 3_600_000).toISOString() })
      .select("id, user_id, user_type, session_token, expires_at")
      .single()
    if (sessionError) throw sessionError
    await Promise.all([
      db.from(table).update({ last_login: new Date().toISOString() }).eq("id", account.id),
      db.from("user_sessions").delete().eq("user_id", account.id).lt("expires_at", new Date().toISOString()),
    ])

    const user: Partial<Account> = { ...account }
    delete user.password_hash
    if (isFaculty) delete user.phone
    return NextResponse.json({ success: true, message: "Login successful", user, session, role })
  } catch (error) {
    console.error(`${role} sign-in error:`, error)
    return fail("Sign-in is not working at the moment. Please try again, or tell the administrator.", 500)
  }
}

import type { NextRequest } from "next/server"
import { getServiceClient } from "@/lib/server"
import type { UserRole } from "@/lib/auth"

/** Session token of a request: the cookie, or the header for calls made before it is set */
export const sessionToken = (request: NextRequest): string | null =>
  request.headers.get("x-session-token") || request.cookies.get("timetable_session_token")?.value || null

const ACCOUNT_TABLE: Record<UserRole, string> = {
  admin: "admin_users",
  college_admin: "timetable_administrators",
  department_admin: "department_admins",
  faculty: "faculty",
}

// Resolves the caller of an API route. Returns null unless the session is valid and belongs
// to one of `roles`.
export async function getRequestSession(request: NextRequest, roles: UserRole[]): Promise<{ userId: string; role: UserRole } | null> {
  const token = sessionToken(request)
  if (!token) return null

  const { data: session, error } = await getServiceClient()
    .from("user_sessions")
    .select("user_id, user_type")
    .eq("session_token", token)
    .gt("expires_at", new Date().toISOString())
    .maybeSingle()
  if (error) throw error

  if (!session || !roles.includes(session.user_type as UserRole)) return null
  const role = session.user_type as UserRole

  // An account switched off after signing in stops working at once, like in the database rules
  const { data: account, error: accountError } = await getServiceClient().from(ACCOUNT_TABLE[role]).select("id").eq("id", session.user_id).eq("is_active", true).maybeSingle()
  if (accountError) throw accountError
  return account && { userId: session.user_id, role }
}

export function generateSessionToken(): string {
  const array = new Uint8Array(32)
  crypto.getRandomValues(array)
  return Array.from(array, byte => byte.toString(16).padStart(2, '0')).join('')
}

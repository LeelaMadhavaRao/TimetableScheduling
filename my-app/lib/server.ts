import { createServerClient } from "@supabase/ssr"
import { cookies } from "next/headers"
import { redirect } from "next/navigation"

/**
 * Database access as the signed-in user, for server pages: the session token goes along and the
 * database applies the same limits as in the browser (scripts/026).
 */
export async function getSupabaseServerClient() {
  const cookieStore = await cookies()
  const token = cookieStore.get('timetable_session_token')?.value

  return createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    cookies: {
      getAll() {
        return cookieStore.getAll()
      },
      setAll(cookiesToSet) {
        try {
          cookiesToSet.forEach(({ name, value, options }) => cookieStore.set(name, value, options))
        } catch {
          // Ignore errors in Server Components
        }
      },
    },
    global: token ? { headers: { 'x-session-token': token } } : undefined,
  })
}

/**
 * Full-access client for what the browser must not reach: accounts, sessions, leave, cover,
 * shared links, and writing timetables. Server only. Every caller checks the session (or a
 * share token) first and limits its queries to that user's college or department.
 */
export function getServiceClient() {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!key) throw new Error("SUPABASE_SERVICE_ROLE_KEY is not configured on the server")
  return createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, key, { cookies: { getAll: () => [], setAll: () => {} }, auth: { persistSession: false, autoRefreshToken: false } })
}

/** True when a query failed because scripts/025_editor_cover_sharing.sql has not been run */
export const needsMigration = (error: { code?: string; message: string } | null | undefined): boolean =>
  !!error && (["42P01", "42703", "PGRST205", "PGRST204"].includes(error.code || "") || /schema cache|does not exist/i.test(error.message))

// Validated session of the current request (role taken from the session row, not the cookie)
async function getCurrentSession(expectedRole: string): Promise<{ userId: string } | null> {
  const cookieStore = await cookies()
  const sessionToken = cookieStore.get('timetable_session_token')?.value
  if (!sessionToken) return null

  const supabase = getServiceClient()
  const { data: session } = await supabase
    .from('user_sessions')
    .select('user_id, user_type, expires_at')
    .eq('session_token', sessionToken)
    .eq('user_type', expectedRole)
    .gt('expires_at', new Date().toISOString())
    .maybeSingle()

  return session ? { userId: session.user_id } : null
}

// Current college administrator; their id is the college id
export async function getCurrentCollegeAdminId(): Promise<string | null> {
  const session = await getCurrentSession('college_admin')
  return session?.userId || null
}

export interface CurrentDepartmentAdmin {
  id: string
  departmentId: string
  collegeId: string
  departmentName: string
  departmentCode: string
}

// Current department administrator with the department and college they act for
export async function getCurrentDepartmentAdmin(): Promise<CurrentDepartmentAdmin | null> {
  const session = await getCurrentSession('department_admin')
  if (!session) return null

  const supabase = getServiceClient()
  const { data } = await supabase
    .from('department_admins')
    .select('id, department_id, college_id, departments(name, code)')
    .eq('id', session.userId)
    .eq('is_active', true)
    .maybeSingle()
  if (!data) return null

  const department = data.departments as unknown as { name: string; code: string } | null
  return {
    id: data.id,
    departmentId: data.department_id,
    collegeId: data.college_id,
    departmentName: department?.name || '',
    departmentCode: department?.code || '',
  }
}

// For server pages: the signed-in college admin's id, or a redirect to their login page
// (instead of rendering an empty page when the session cookie is missing or belongs to
// another role)
export async function requireCollegeAdminId(): Promise<string> {
  const id = await getCurrentCollegeAdminId()
  if (!id) redirect("/login/college-admin")
  return id
}

export async function requireDepartmentAdmin(): Promise<CurrentDepartmentAdmin> {
  const admin = await getCurrentDepartmentAdmin()
  if (!admin) redirect("/login/department-admin")
  return admin
}

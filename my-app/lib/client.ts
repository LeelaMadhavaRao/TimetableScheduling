import { createBrowserClient } from "@supabase/ssr"

let client: ReturnType<typeof createBrowserClient> | null = null

/**
 * Database access from the browser. Each query carries the session token, which the database
 * uses to decide what may be read or changed (scripts/026). Edge functions get the token in
 * their request body instead, so the header goes to the data API only.
 */
const withSession: typeof fetch = async (input, init) => {
  const request = new Request(input, init)
  if (!request.url.includes("/rest/v1/")) return fetch(request)
  const token = localStorage.getItem("timetable_session_token")
  if (token) request.headers.set("x-session-token", token)

  // The database hides rows the user may not touch, so changing one is "successful" with no rows
  // changed, e.g. after the session ended in an open tab. Report that instead of losing the edit.
  const oneRow = ["PATCH", "DELETE"].includes(request.method) && new URL(request.url).searchParams.get("id")?.startsWith("eq.")
  if (oneRow) request.headers.append("Prefer", "count=exact")
  const response = await fetch(request)
  const refused = oneRow && response.ok ? response.headers.get("content-range")?.endsWith("/0") : response.status === 401 || response.status === 403
  return refused ? Response.json({ code: "42501", message: "Nothing was saved. Your session may have ended: sign in again, then retry." }, { status: 403 }) : response
}

export function getSupabaseBrowserClient() {
  if (client) {
    return client
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY

  if (!supabaseUrl) {
    throw new Error("Missing environment variable: NEXT_PUBLIC_SUPABASE_URL")
  }

  if (!supabaseAnonKey) {
    throw new Error("Missing environment variable: NEXT_PUBLIC_SUPABASE_ANON_KEY")
  }

  client = createBrowserClient(supabaseUrl, supabaseAnonKey, { global: { fetch: withSession } })

  return client
}

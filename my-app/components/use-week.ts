"use client"

import { useEffect, useState } from "react"
import { getStoredSessionToken } from "@/lib/auth"
import { getSupabaseBrowserClient } from "@/lib/client"
import { DEFAULT_WEEK, weekOrDefault, type Week } from "@/supabase/functions/_shared/week"

// The signed-in user's college week. Read once per session, shared by every grid on the page.

let loaded: { token: string | null; week: Promise<Week> } | null = null

function load(): Promise<Week> {
  const token = getStoredSessionToken()
  if (!loaded || loaded.token !== token) {
    const query = getSupabaseBrowserClient().from("college_settings").select("week").limit(1).maybeSingle()
    loaded = { token, week: Promise.resolve(query).then((r: { data: { week: unknown } | null }) => weekOrDefault(r.data?.week), () => DEFAULT_WEEK) }
  }
  return loaded.week
}

/** Call after saving new timings */
export const forgetWeek = () => {
  loaded = null
}

/** `given` skips the query, e.g. on the public page where nobody is signed in */
export function useWeek(given?: Week): Week {
  const [week, setWeek] = useState<Week>(given ?? DEFAULT_WEEK)
  useEffect(() => {
    if (given) return
    let live = true
    load().then((w) => live && setWeek(w))
    return () => {
      live = false
    }
  }, [given])
  return given ?? week
}

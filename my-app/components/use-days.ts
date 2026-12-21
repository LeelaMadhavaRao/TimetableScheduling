"use client"

import { useEffect, useState } from "react"
import { getSupabaseBrowserClient } from "@/lib/client"
import type { CollegeDay } from "@/lib/college-days"

/** Holidays, exams and events of the signed-in user's college, from today on */
export function useDays(): CollegeDay[] {
  const [days, setDays] = useState<CollegeDay[]>([])
  useEffect(() => {
    let live = true
    getSupabaseBrowserClient()
      .from("college_days")
      .select("id, kind, name, from_date, to_date")
      .gte("to_date", new Date().toLocaleDateString("en-CA"))
      .order("from_date")
      .then(({ data }: { data: CollegeDay[] | null }) => live && data && setDays(data))
    return () => {
      live = false
    }
  }, [])
  return days
}

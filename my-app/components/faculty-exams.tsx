"use client"

import { useEffect, useState } from "react"
import { GraduationCap } from "lucide-react"
import { readable } from "@/lib/exams"

interface Duty {
  id: string
  exam: string
  date: string
  session: string
  start: string
  end: string
  room: string
  classes: string
  students: number
  together: string
}

/** Invigilation duties of the signed-in teacher; nothing is shown when there are none */
export function FacultyExams() {
  const [duties, setDuties] = useState<Duty[]>([])
  useEffect(() => {
    fetch("/api/faculty/exams")
      .then((r) => (r.ok ? r.json() : { duties: [] }))
      .then((b) => setDuties(b.duties))
      .catch(() => {})
  }, [])
  if (duties.length === 0) return null
  return (
    <section className="mt-8 rounded-lg border border-slate-700 bg-slate-800/50 p-6">
      <h2 className="mb-3 flex items-center gap-2 text-lg font-semibold text-white"><GraduationCap className="size-5 text-emerald-400" />Exam duties</h2>
      <ul className="divide-y divide-slate-700">
        {duties.map((d) => (
          <li key={d.id} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 py-3 text-sm">
            <span className="font-medium text-white">{readable(d.date)}, {d.start}–{d.end}</span>
            <span className="text-slate-200">{d.room} · {d.students} students of {d.classes}{d.together && ` · with ${d.together}`}</span>
            <span className="text-slate-400">{d.exam}, {d.session}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}

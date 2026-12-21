import type { Metadata } from "next"
import { SharedWeek } from "@/components/shared-week"
import { loadShared } from "@/lib/share-server"
import type { By } from "@/lib/timetable-export"

// Public, read-only. Anyone with the link sees the department's published timetable and
// nothing else; the department can switch the link off at any time.

export const dynamic = "force-dynamic"
export const metadata: Metadata = { title: "Timetable", robots: { index: false, follow: false } }

export default async function SharePage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ by?: string; id?: string }> }) {
  const { token } = await params
  const { by, id } = await searchParams
  const shared = await loadShared(token)

  return (
    <main className="min-h-screen bg-slate-900 px-4 py-8 print:min-h-0 print:bg-white print:p-0">
      <div className="mx-auto max-w-7xl space-y-6 print:max-w-none">
        {shared ? (
          <>
            <header>
              <h1 className="text-2xl font-bold text-white print:text-black">{shared.department} timetable</h1>
              {shared.college && <p className="text-slate-300 print:text-black">{shared.college}</p>}
            </header>
            <SharedWeek exams={shared.exams} today={shared.today} slots={shared.slots} token={token} week={shared.week} days={shared.days} initial={id && ["section", "faculty", "classroom"].includes(by || "") ? { by: by as By, id } : undefined} />
          </>
        ) : (
          <div className="py-24 text-center">
            <h1 className="text-xl font-semibold text-white">This link is not active</h1>
            <p className="text-slate-300">Ask the department for the current link.</p>
          </div>
        )}
      </div>
    </main>
  )
}

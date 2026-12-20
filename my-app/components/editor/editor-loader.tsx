"use client"

import { useEffect, useState } from "react"
import { Loader2 } from "lucide-react"
import { TimetableEditor } from "./timetable-editor"
import type { Loaded } from "./use-editor"

export function EditorLoader({ jobId }: { jobId: string }) {
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const abort = new AbortController()
    fetch(`/api/timetable/editor?job=${encodeURIComponent(jobId)}`, { signal: abort.signal })
      .then(async (r) => {
        const body = await r.json()
        if (!r.ok) throw new Error(body.message)
        setLoaded(body)
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError(e instanceof Error ? e.message : "The timetable could not be loaded")
      })
    return () => abort.abort()
  }, [jobId])

  if (error) return <p role="alert" className="rounded-lg border border-red-500/40 bg-red-500/10 p-4 text-red-200">{error}</p>
  if (!loaded) return <p className="flex items-center gap-2 p-8 text-slate-300"><Loader2 className="size-5 animate-spin" />Opening the timetable…</p>
  return (
    <>
      {loaded.dropped > 0 && (
        <p className="mb-4 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-200">
          {loaded.dropped} class{loaded.dropped === 1 ? " was" : "es were"} left out because the subject is no longer assigned to that class.
        </p>
      )}
      <TimetableEditor loaded={loaded} />
    </>
  )
}

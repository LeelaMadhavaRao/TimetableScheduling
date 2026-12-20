"use client"

import { useEffect, useState } from "react"
import { Link2, Loader2, Share2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog"

/** Turns the department's read-only link on or off */
export function SharePanel() {
  const [open, setOpen] = useState(false)
  const [token, setToken] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const url = token ? `${window.location.origin}/share/${token}` : ""

  const call = async (init?: RequestInit) => {
    setBusy(true)
    setNote(null)
    try {
      const r = await fetch("/api/timetable/share", init)
      const body = await r.json()
      if (r.ok) setToken(body.token)
      else setNote(body.message)
    } catch {
      setNote("No connection. Please try again.")
    } finally {
      setBusy(false)
    }
  }
  const set = (enabled: boolean) => call({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled }) })
  useEffect(() => {
    if (open) call()
  }, [open])

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild><Button size="sm"><Share2 />Share</Button></DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Share with students</DialogTitle>
          <DialogDescription>Anyone with the link sees your published timetables, including teacher names and rooms, without signing in. It always shows the latest published version.</DialogDescription>
        </DialogHeader>
        {token ? (
          <div className="space-y-3">
            <input readOnly aria-label="Link" value={url} onFocus={(e) => e.target.select()} className="h-9 w-full rounded-md border border-slate-600 bg-slate-900 px-3 text-sm text-white" />
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => navigator.clipboard.writeText(url).then(() => setNote("Link copied"), () => setNote("Select the link and copy it"))}><Link2 />Copy link</Button>
              <Button variant="outline" disabled={busy} onClick={() => set(true)}>Make a new link</Button>
              <Button variant="outline" disabled={busy} onClick={() => set(false)}>Turn off</Button>
            </div>
            <p className="text-xs text-slate-400">A new link, or turning it off, stops the old one at once.</p>
          </div>
        ) : (
          <Button disabled={busy} onClick={() => set(true)}>{busy ? <Loader2 className="animate-spin" /> : <Link2 />}Create link</Button>
        )}
        {note && <p role="status" className="text-sm text-slate-200">{note}</p>}
      </DialogContent>
    </Dialog>
  )
}

"use client"

import { useState } from "react"
import { KeyRound, Loader2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { MIN_PASSWORD } from "@/lib/auth"

const EMPTY = { current: "", next: "", again: "" }

/** Button and dialog to change the signed-in administrator's password */
export function PasswordDialog({ label, className }: { label?: string; className?: string }) {
  const [open, setOpen] = useState(false)
  const [form, setForm] = useState(EMPTY)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (form.next !== form.again) return setMessage({ ok: false, text: "The two new passwords are different" })
    setBusy(true)
    setMessage(null)
    try {
      const response = await fetch("/api/auth/password", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ current: form.current, next: form.next }) })
      const result = await response.json()
      setMessage({ ok: response.ok, text: result.message })
      if (response.ok) setForm(EMPTY)
    } catch {
      setMessage({ ok: false, text: "No connection. Please try again." })
    } finally {
      setBusy(false)
    }
  }

  const field = (key: keyof typeof EMPTY, text: string, autoComplete: string) => (
    <div className="space-y-1.5">
      <Label htmlFor={`password-${key}`}>{text}</Label>
      <Input id={`password-${key}`} type="password" required minLength={key === "current" ? undefined : MIN_PASSWORD} autoComplete={autoComplete} value={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.value })} />
    </div>
  )

  return (
    <Dialog open={open} onOpenChange={(value) => { setOpen(value); setForm(EMPTY); setMessage(null) }}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm" title="Change password" aria-label="Change password" className={className ?? "text-slate-300 hover:text-white hover:bg-blue-500/10"}>
          <KeyRound className="w-4 h-4" />
          {label}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Change password</DialogTitle>
          <DialogDescription>At least {MIN_PASSWORD} characters. Your other devices are signed out.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          {field("current", "Current password", "current-password")}
          {field("next", "New password", "new-password")}
          {field("again", "New password again", "new-password")}
          {message && <p role="status" className={message.ok ? "text-sm text-emerald-400" : "text-sm text-red-400"}>{message.text}</p>}
          <Button type="submit" disabled={busy} className="w-full">
            {busy && <Loader2 className="w-4 h-4 animate-spin" />}
            Change password
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  )
}

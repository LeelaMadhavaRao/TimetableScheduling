"use client"

import Link from "next/link"
import { useRef, useState } from "react"
import { useRouter } from "next/navigation"
import { AlertTriangle, CheckCircle2, Download, FileSpreadsheet, Loader2, Upload } from "lucide-react"
import { Button } from "@/components/ui/button"
import { IMPORT_COLUMNS, parseDelimited, type Cell, type ImportKind, type RowIssue } from "@/lib/import-plan"
import { saveFile } from "@/lib/timetable-export"

interface Preview {
  summary: { label: string; create: number; update: number; same: number }[]
  issues: RowIssue[]
  warnings: RowIssue[]
}

const TEXT: Record<ImportKind, { file: string; hint: string }> = {
  plan: { file: "teaching-plan", hint: "One row per subject of a class. The classes and subjects are created for you; teachers must already be in the college list." },
  teachers: { file: "teachers", hint: "One row per teacher. Teachers sign in with their code and phone number." },
  rooms: { file: "rooms", hint: "One row per classroom or lab." },
}

const post = async (body: object) => {
  const response = await fetch("/api/import", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
  return { ok: response.ok, ...(await response.json()) }
}

/** `next` is where to go once the rows are in */
export function ImportWizard({ kind, next }: { kind: ImportKind; next: { href: string; label: string } }) {
  const router = useRouter()
  const file = useRef<HTMLInputElement>(null)
  const [table, setTable] = useState<Cell[][] | null>(null)
  const [source, setSource] = useState("")
  const [pasted, setPasted] = useState("")
  const [preview, setPreview] = useState<Preview | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)
  const [over, setOver] = useState(false)
  const columns = IMPORT_COLUMNS[kind]

  const check = async (rows: Cell[][], name: string) => {
    setBusy(true)
    setError(null)
    setPreview(null)
    setDone(false)
    setTable(rows)
    setSource(name)
    try {
      const result = await post({ kind, table: rows })
      if (!result.ok) return setError(result.message)
      setPreview(result)
    } catch {
      setError("No connection. Please try again.")
    } finally {
      setBusy(false)
    }
  }

  const readFile = async (f: File | undefined) => {
    if (!f) return
    if (f.size > 5_000_000) return setError("The file is larger than 5 MB")
    try {
      if (/\.xlsx$/i.test(f.name)) {
        const { readSheet } = await import("read-excel-file/browser")
        await check((await readSheet(f)) as Cell[][], f.name)
      } else if (/\.(csv|tsv|txt)$/i.test(f.name)) await check(parseDelimited(await f.text()), f.name)
      else setError("Choose an .xlsx or .csv file. Older .xls files can be saved as .xlsx in Excel.")
    } catch (e) {
      console.error("Import file error:", e)
      setError("This file could not be read. Open it in Excel and save it again as .xlsx.")
    }
  }

  const apply = async () => {
    setBusy(true)
    setError(null)
    try {
      const result = await post({ kind, table, apply: true })
      if (!result.ok) {
        if (result.issues) setPreview(result)
        return setError(result.message)
      }
      setDone(true)
      router.refresh()
    } catch {
      setError("No connection. It is safe to import the same file again.")
    } finally {
      setBusy(false)
    }
  }

  const template = async () => {
    const { default: write } = await import("write-excel-file/browser")
    const cell = (value: string | number) => (typeof value === "number" ? { value, type: Number } : { value, type: String })
    const data = [columns.map((c) => ({ value: c.label, type: String, fontWeight: "bold" as const, backgroundColor: "#DCE6F5" })), columns.map((c) => cell(c.example[0])), columns.map((c) => cell(c.example[1]))]
    saveFile(await write(data, { columns: columns.map(() => ({ width: 18 })) }).toBlob(), `${TEXT[kind].file}.xlsx`)
  }

  const changes = preview?.summary.reduce((n, s) => n + s.create + s.update, 0) ?? 0

  return (
    <div className="space-y-5">
      <section className="rounded-lg border border-slate-700 bg-slate-800/60 p-5">
        <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
          <p className="max-w-prose text-sm text-slate-300">{TEXT[kind].hint}</p>
          <Button variant="outline" size="sm" onClick={template}><Download />Download template</Button>
        </div>
        <div
          onDragOver={(e) => { e.preventDefault(); setOver(true) }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => { e.preventDefault(); setOver(false); readFile(e.dataTransfer.files[0]) }}
          className={`flex flex-col items-center gap-3 rounded-lg border-2 border-dashed p-8 text-center ${over ? "border-blue-400 bg-blue-500/10" : "border-slate-600"}`}
        >
          <FileSpreadsheet className="size-8 text-slate-400" />
          <p className="text-white">Drop an Excel or CSV file here</p>
          <Button onClick={() => file.current?.click()} disabled={busy}><Upload />Choose file</Button>
          <input ref={file} type="file" accept=".xlsx,.csv,.tsv,.txt" className="hidden" onChange={(e) => { readFile(e.target.files?.[0]); e.target.value = "" }} />
        </div>
        <details className="mt-4">
          <summary className="cursor-pointer text-sm text-slate-300 hover:text-white">Or paste cells copied from Excel or Google Sheets</summary>
          <textarea
            aria-label="Pasted cells"
            value={pasted}
            onChange={(e) => setPasted(e.target.value)}
            rows={6}
            placeholder={columns.map((c) => c.label).join("\t")}
            className="mt-2 w-full rounded-md border border-slate-600 bg-slate-900 p-3 font-mono text-xs text-white"
          />
          <Button size="sm" className="mt-2" disabled={!pasted.trim() || busy} onClick={() => check(parseDelimited(pasted), "Pasted cells")}>Check pasted cells</Button>
        </details>
        <p className="mt-4 text-xs text-slate-400">Columns: {columns.map((c) => c.label + (c.required ? "" : " (optional)")).join(", ")}. Any order works.</p>
      </section>

      {busy && <p className="flex items-center gap-2 text-slate-300"><Loader2 className="size-4 animate-spin" />Checking every row…</p>}
      {error && <p role="alert" className="rounded-md border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-200">{error}</p>}

      {preview && !busy && (
        <section aria-label="Result of the check" className="space-y-4 rounded-lg border border-slate-700 bg-slate-800/60 p-5">
          <h2 className="font-semibold text-white">{done ? "Import finished" : `What will happen with ${source}`}</h2>
          <table className="w-full max-w-lg text-sm">
            <thead><tr className="text-left text-slate-400"><th className="py-1 font-medium"></th><th className="font-medium">{done ? "Added" : "New"}</th><th className="font-medium">{done ? "Updated" : "To update"}</th><th className="font-medium">Unchanged</th></tr></thead>
            <tbody>
              {preview.summary.map((s) => (
                <tr key={s.label} className="border-t border-slate-700 text-white"><td className="py-2">{s.label}</td><td>{s.create}</td><td>{s.update}</td><td>{s.same}</td></tr>
              ))}
            </tbody>
          </table>

          {preview.issues.length > 0 && (
            <div>
              <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold text-red-300"><AlertTriangle className="size-4" />{preview.issues.length} to fix in the sheet. Nothing is imported until these are gone.</h3>
              <ul className="max-h-64 space-y-1 overflow-y-auto rounded-md bg-slate-900/60 p-3 text-sm text-slate-200">
                {preview.issues.map((i, n) => <li key={n}><span className="mr-2 inline-block min-w-16 text-slate-400">Row {i.row}</span>{i.text}</li>)}
              </ul>
            </div>
          )}
          {preview.warnings.length > 0 && (
            <div>
              <h3 className="mb-2 text-sm font-semibold text-amber-200">Worth checking</h3>
              <ul className="max-h-40 space-y-1 overflow-y-auto rounded-md bg-slate-900/60 p-3 text-sm text-slate-200">
                {preview.warnings.map((i, n) => <li key={n}>{i.row > 0 && <span className="mr-2 inline-block min-w-16 text-slate-400">Row {i.row}</span>}{i.text}</li>)}
              </ul>
            </div>
          )}

          {done ? (
            <div className="flex flex-wrap items-center gap-3">
              <p className="flex items-center gap-2 text-emerald-300"><CheckCircle2 className="size-5" />Saved</p>
              <Button asChild><Link href={next.href}>{next.label}</Link></Button>
            </div>
          ) : (
            <div className="space-y-2">
              <Button onClick={apply} disabled={preview.issues.length > 0 || changes === 0} className="bg-emerald-600 hover:bg-emerald-500 text-white">
                <Upload />{changes === 0 && preview.issues.length === 0 ? "Already up to date" : "Import"}
              </Button>
              <p className="text-xs text-slate-400">Importing never deletes anything. Rows missing from the sheet stay as they are.</p>
            </div>
          )}
        </section>
      )}
    </div>
  )
}

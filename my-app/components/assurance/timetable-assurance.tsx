"use client"

import { type ReactNode, useMemo, useState } from "react"
import { Loader2, Plus, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { useWeek } from "@/components/use-week"
import { weekDays } from "@/lib/week-view"
import type { FairnessReport } from "@/lib/fairness"

interface Option {
  id: string
  label: string
}

export interface AssuranceTimetable extends Option {
  published: boolean
}

interface Props {
  sections: Option[]
  timetables: AssuranceTimetable[]
  faculty: Option[]
  rooms: Option[]
}

interface Diagnosis {
  verdict: "feasible" | "infeasible" | "undecided"
  conflict: { rule: string; text: string }[]
  conflictMinimal: boolean
  fix: { actions: { text: string }[]; provenCheapest: boolean; verified: boolean } | null
  bottlenecks: { name: string; needed: number; available: number; load: number | null }[]
  solveTimeMs: number
}

interface Place {
  day: number
  startPeriod: number
  roomId: string
  facultyId: string
}

interface Repair {
  provenMinimal: boolean
  changes: { sectionName: string; subjectCode: string; periods: number; kind: "time" | "room" | "substitute" | "lost"; from: Place | null; to: Place | null }[]
  periodsTotal: number
  periodsKept: number
  periodsMoved: number
  periodsSubstituted: number
  periodsRoomChanged: number
  periodsLost: number
  disruptionCost: number
  hardViolations: number
  qualityBefore: number
  qualityAfter: number
  solveTimeMs: number
}

interface Resilience {
  kind: "faculty" | "room"
  scenarios: { id: string; day: number; periodsAffected: number; outcome: "absorbed" | "fails" | "unknown"; periodsLost?: number }[]
  scenariosPossible: number
  scenariosTested: number
  resilienceScore: number | null
  meanPeriodsMoved: number | null
  baselinePeriodsMissing: number
  baselineNeedsRepair: boolean
}

interface Disruption {
  type: "faculty" | "room"
  id: string
  days: number[]
}

const panel = "rounded-lg border border-slate-700 bg-slate-800/50 p-4 space-y-4"
const th = "text-left font-medium text-slate-400 py-2 pr-4"
const td = "py-2 pr-4 text-slate-200"
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`
const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`

/** One request at a time, with its own error and result */
function useCheck<T>() {
  const [running, setRunning] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<T | null>(null)
  const run = async (body: Record<string, unknown>) => {
    setRunning(true)
    setError(null)
    setResult(null)
    try {
      const response = await fetch("/api/timetable/assurance", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      })
      const data = await response.json()
      if (!response.ok || !data.success) setError(data.message || "The check failed")
      else setResult(data)
    } catch {
      setError("Could not reach the server. Try again.")
    } finally {
      setRunning(false)
    }
  }
  const clear = () => {
    setResult(null)
    setError(null)
  }
  return { running, error, result, run, clear }
}

function RunButton({ running, disabled, onClick, children }: { running: boolean; disabled?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <Button onClick={onClick} disabled={running || disabled} className="bg-emerald-600 hover:bg-emerald-700 text-white">
      {running && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
      {children}
    </Button>
  )
}

function Failure({ message }: { message: string | null }) {
  return message ? <div role="alert" className="p-3 rounded bg-red-500/10 border border-red-500/30 text-red-300 text-sm">{message}</div> : null
}

function Pick({ label, value, onChange, options, placeholder = "Select..." }: { label: string; value: string; onChange: (v: string) => void; options: Option[]; placeholder?: string }) {
  return (
    <div className="space-y-1 min-w-0">
      <Label className="text-slate-300 text-xs">{label}</Label>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger className="w-full" aria-label={label}><SelectValue placeholder={placeholder} /></SelectTrigger>
        <SelectContent className="max-w-[calc(100vw-2rem)]">
          {options.map((o) => <SelectItem key={o.id} value={o.id}>{o.label}</SelectItem>)}
        </SelectContent>
      </Select>
    </div>
  )
}

function Toggle({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`px-3 py-1 rounded-full text-xs border ${active ? "bg-emerald-600 border-emerald-500 text-white" : "border-slate-600 text-slate-300 hover:bg-slate-800"}`}
    >
      {children}
    </button>
  )
}

function Substitutes({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex items-center gap-2 text-sm text-slate-300">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="accent-emerald-600" />
      Allow a substitute who already teaches the same subject in this timetable
    </label>
  )
}

function Diagnose({ sections }: { sections: Option[] }) {
  const [selected, setSelected] = useState<string[]>(sections.map((s) => s.id))
  const { running, error, result, run, clear } = useCheck<Diagnosis>()
  const toggle = (id: string) => {
    clear()
    setSelected((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]))
  }
  return (
    <div className={panel}>
      <p className="text-sm text-slate-300">
        Checks, before generating, whether the chosen sections can be scheduled around everything already published. If not, it names the rules that conflict and the cheapest fix.
      </p>
      <div className="flex flex-wrap gap-2">
        {sections.map((s) => <Toggle key={s.id} active={selected.includes(s.id)} onClick={() => toggle(s.id)}>{s.label}</Toggle>)}
      </div>
      <RunButton running={running} disabled={selected.length === 0} onClick={() => run({ action: "diagnose", sectionIds: selected })}>Check feasibility</RunButton>
      <Failure message={error} />
      {result && (
        <div className="space-y-4">
          {result.verdict === "feasible" && <p className="text-emerald-300 font-medium">These sections can be scheduled. The solver found a complete clash-free timetable in {seconds(result.solveTimeMs)}.</p>}
          {result.verdict === "undecided" && result.conflict.length === 0 && <p className="text-amber-300 font-medium">No answer within the time limit. Try fewer sections.</p>}
          {result.verdict === "undecided" && result.conflict.length > 0 && (
            <div>
              <p className="text-amber-300 font-medium">Some linked classes found no place.</p>
              <ul className="space-y-1 text-sm text-slate-200">{result.conflict.map((c, i) => <li key={i}>{c.text}</li>)}</ul>
              <p className="text-sm text-slate-400">Free one of their teachers or rooms, or change the group under Groups.</p>
            </div>
          )}
          {result.verdict === "infeasible" && (
            <>
              <div>
                <p className="text-red-300 font-medium">No timetable exists for these inputs.</p>
                <p className="text-sm text-slate-400">
                  {result.conflictMinimal ? "These rules cannot all hold. Relaxing any one of them resolves this conflict:" : "These rules cannot all hold together:"}
                </p>
              </div>
              <ul className="space-y-1 text-sm text-slate-200">
                {result.conflict.map((c, i) => <li key={i}><span className="text-slate-400">{c.rule}:</span> {c.text}</li>)}
              </ul>
              {result.fix && (
                <div>
                  <p className="text-white font-medium">{result.fix.provenCheapest ? "Cheapest fix" : "Suggested fix"}</p>
                  <ul className="list-disc pl-5 text-sm text-slate-200">{result.fix.actions.map((a, i) => <li key={i}>{a.text}</li>)}</ul>
                  <p className="text-xs text-slate-400 mt-1">
                    {result.fix.verified ? "Tested: with this change, a complete clash-free timetable exists." : "Not confirmed with a full timetable. Run the check again after making the change."}
                  </p>
                </div>
              )}
            </>
          )}
          {result.bottlenecks.length > 0 && <div>
            <p className="text-white font-medium">Tightest resources</p>
            <table className="text-sm">
              <thead><tr><th className={th}>Resource</th><th className={th}>Periods needed</th><th className={th}>Periods free</th><th className={th}>Used</th></tr></thead>
              <tbody>
                {result.bottlenecks.map((b) => (
                  <tr key={b.name} className="border-t border-slate-700">
                    <td className={td}>{b.name}</td>
                    <td className={td}>{b.needed}</td>
                    <td className={td}>{b.available}</td>
                    <td className={td}>{b.load === null ? "none free" : `${Math.round(b.load * 100)}%`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>}
        </div>
      )}
    </div>
  )
}

function RepairTab({ timetables, faculty, rooms }: Omit<Props, "sections">) {
  const DAYS = weekDays(useWeek())
  const [jobId, setJobId] = useState(timetables[0]?.id || "")
  const [items, setItems] = useState<Disruption[]>([{ type: "faculty", id: "", days: [] }])
  const [substitutes, setSubstitutes] = useState(true)
  const { running, error, result, run, clear } = useCheck<Repair>()
  const saving = useCheck<{ message: string }>()
  const names = useMemo(() => new Map([...faculty, ...rooms].map((o) => [o.id, o.label])), [faculty, rooms])

  const change = (update: () => void) => {
    clear()
    saving.clear()
    update()
  }
  const edit = (i: number, patch: Partial<Disruption>) => change(() => setItems((all) => all.map((d, j) => (j === i ? { ...d, ...patch } : d))))
  const request = { jobId, disruptions: items, allowSubstitutes: substitutes }
  const where = (p: Place | null) => (p ? `${DAYS[p.day]} P${p.startPeriod}, ${names.get(p.roomId) ?? "?"}` : "-")
  const published = timetables.find((t) => t.id === jobId)?.published
  const KIND = { time: "Moved", room: "New room", substitute: "Substitute", lost: "Cannot be placed" }

  return (
    <div className={panel}>
      <p className="text-sm text-slate-300">
        Enter every absence or closure at once. The repair loses as few periods as possible, then disturbs as few classes as possible. Nothing changes until you save and publish.
      </p>
      <Pick label="Timetable" value={jobId} onChange={(v) => change(() => setJobId(v))} options={timetables} />
      {items.map((d, i) => (
        <div key={i} className="grid grid-cols-1 md:grid-cols-[10rem_1fr_auto_auto] gap-3 md:items-end">
          <Pick label="Unavailable" value={d.type} onChange={(v) => edit(i, { type: v as Disruption["type"], id: "" })} options={[{ id: "faculty", label: "Teacher" }, { id: "room", label: "Room" }]} />
          <Pick label={d.type === "faculty" ? "Teacher" : "Room"} value={d.id} onChange={(v) => edit(i, { id: v })} options={d.type === "faculty" ? faculty : rooms} />
          <div className="space-y-1">
            <Label className="text-slate-300 text-xs">Days (none = whole week)</Label>
            <div className="flex flex-wrap gap-1 pb-1">
              {DAYS.map((day, n) => (
                <Toggle key={day} active={d.days.includes(n)} onClick={() => edit(i, { days: d.days.includes(n) ? d.days.filter((x) => x !== n) : [...d.days, n].sort() })}>{day.slice(0, 3)}</Toggle>
              ))}
            </div>
          </div>
          <Button variant="ghost" size="icon" aria-label="Remove" disabled={items.length === 1} onClick={() => change(() => setItems((all) => all.filter((_, j) => j !== i)))}><X className="w-4 h-4" /></Button>
        </div>
      ))}
      <Button variant="outline" size="sm" disabled={items.length >= 20} onClick={() => change(() => setItems((all) => [...all, { type: "faculty", id: "", days: [] }]))}><Plus className="w-4 h-4 mr-1" />Add another</Button>
      <Substitutes checked={substitutes} onChange={(v) => change(() => setSubstitutes(v))} />
      <RunButton running={running} disabled={!jobId || items.some((d) => !d.id)} onClick={() => { saving.clear(); run({ action: "repair", ...request }) }}>Find the smallest repair</RunButton>
      <Failure message={error} />
      {result && (
        <div className="space-y-3">
          <p className="text-white font-medium">
            {result.changes.length === 0
              ? "No class is affected."
              : `${plural(result.periodsKept, "period")} of ${result.periodsTotal} stay exactly as they are. ${plural(result.periodsMoved, "period")} moved, ${result.periodsSubstituted} covered by a substitute, ${result.periodsRoomChanged} in a new room, ${result.periodsLost} could not be placed.`}
          </p>
          <p className="text-sm text-slate-400">
            {result.provenMinimal ? "Proven: no repair loses fewer periods or causes less disruption." : "Best repair found in the time limit; a smaller one may exist."}{" "}
            Quality {result.qualityBefore.toFixed(3)} before, {result.qualityAfter.toFixed(3)} after. {seconds(result.solveTimeMs)}.
          </p>
          {result.hardViolations > result.periodsLost && (
            <p className="text-sm text-amber-300">{plural(result.hardViolations - result.periodsLost, "other scheduling rule")} still broken. Review before publishing.</p>
          )}
          {result.changes.length > 0 && (
            <>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead><tr><th className={th}>Section</th><th className={th}>Subject</th><th className={th}>Change</th><th className={th}>From</th><th className={th}>To</th></tr></thead>
                  <tbody>
                    {result.changes.map((c, i) => (
                      <tr key={i} className="border-t border-slate-700">
                        <td className={td}>{c.sectionName}</td>
                        <td className={td}>{c.subjectCode}{c.periods > 1 ? ` (${c.periods} periods)` : ""}</td>
                        <td className={`${td} ${c.kind === "lost" ? "text-red-300" : ""}`}>{KIND[c.kind]}</td>
                        <td className={td}>{where(c.from)}</td>
                        <td className={td}>{where(c.to)}{c.kind === "substitute" && c.to ? `, ${names.get(c.to.facultyId) ?? "?"}` : ""}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {published ? (
                <Button
                  variant="outline"
                  disabled={saving.running || !!saving.result}
                  onClick={() => saving.run({ action: "save", ...request, expectedCost: result.disruptionCost, expectedLost: result.periodsLost })}
                >
                  {saving.running && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}Save as draft
                </Button>
              ) : <p className="text-sm text-slate-400">Publish this timetable before saving a repair of it.</p>}
            </>
          )}
          <Failure message={saving.error} />
          {saving.result && <p className="text-sm text-emerald-300">{saving.result.message}</p>}
        </div>
      )}
    </div>
  )
}

function StressTest({ timetables, faculty, rooms }: Omit<Props, "sections">) {
  const DAYS = weekDays(useWeek())
  const [jobId, setJobId] = useState(timetables[0]?.id || "")
  const [kind, setKind] = useState("faculty")
  const [substitutes, setSubstitutes] = useState(true)
  const { running, error, result, run, clear } = useCheck<Resilience>()
  const change = (update: () => void) => {
    clear()
    update()
  }
  const names = useMemo(() => new Map([...faculty, ...rooms].map((o) => [o.id, o.label])), [faculty, rooms])
  const failures = result?.scenarios.filter((s) => s.outcome === "fails") ?? []
  const what = result?.kind === "room" ? "room closure" : "absence"
  return (
    <div className={panel}>
      <p className="text-sm text-slate-300">
        Simulates one-day absences or closures, busiest first, and reports which ones would leave classes with nowhere to go. Use it before publishing.
      </p>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <Pick label="Timetable" value={jobId} onChange={(v) => change(() => setJobId(v))} options={timetables} />
        <Pick label="Simulate" value={kind} onChange={(v) => change(() => setKind(v))} options={[{ id: "faculty", label: "One teacher absent for a day" }, { id: "room", label: "One room closed for a day" }]} />
      </div>
      {kind === "faculty" && <Substitutes checked={substitutes} onChange={(v) => change(() => setSubstitutes(v))} />}
      <RunButton running={running} disabled={!jobId} onClick={() => run({ action: "resilience", jobId, kind, allowSubstitutes: substitutes })}>Run stress test</RunButton>
      {running && <p className="text-sm text-slate-400">Solving one repair per scenario. This can take a minute.</p>}
      <Failure message={error} />
      {result && (
        <div className="space-y-3">
          <p className="text-white font-medium">
            {result.resilienceScore === null
              ? "No scenario could be decided in the time limit."
              : `${result.scenariosTested - failures.length} of ${result.scenariosTested} tested ${what}s can be absorbed without losing a class.`}
          </p>
          <p className="text-sm text-slate-400">
            {result.scenariosTested < result.scenariosPossible && `${result.scenariosPossible - result.scenariosTested} less busy or undecided scenarios were not tested. `}
            {result.meanPeriodsMoved !== null && `An absorbed ${what} moves ${result.meanPeriodsMoved.toFixed(1)} periods on average.`}
          </p>
          {(result.baselinePeriodsMissing > 0 || result.baselineNeedsRepair) && (
            <p className="text-sm text-amber-300">This timetable already breaks a rule or misses periods before any {what}, so moves needed to correct that are included.</p>
          )}
          {failures.length > 0 && (
            <table className="text-sm">
              <thead><tr><th className={th}>Single point of failure</th><th className={th}>Day</th><th className={th}>Periods affected</th><th className={th}>Periods lost</th></tr></thead>
              <tbody>
                {failures.map((s) => (
                  <tr key={`${s.id}-${s.day}`} className="border-t border-slate-700">
                    <td className={td}>{names.get(s.id) ?? "?"}</td>
                    <td className={td}>{DAYS[s.day]}</td>
                    <td className={td}>{s.periodsAffected}</td>
                    <td className={`${td} text-red-300`}>{s.periodsLost}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </div>
  )
}

function Fairness({ timetables, faculty }: Pick<Props, "timetables" | "faculty">) {
  const [jobId, setJobId] = useState(timetables[0]?.id || "")
  const { running, error, result, run, clear } = useCheck<FairnessReport>()
  const names = useMemo(() => new Map(faculty.map((o) => [o.id, o.label])), [faculty])
  return (
    <div className={panel}>
      <p className="text-sm text-slate-300">
        Burden = idle periods between classes + classes in the last two periods of the day + days on campus beyond the fewest the load needs (6 periods a day). Classes published by other departments count too.
      </p>
      <Pick label="Timetable" value={jobId} onChange={(v) => { clear(); setJobId(v) }} options={timetables} />
      <RunButton running={running} disabled={!jobId} onClick={() => run({ action: "fairness", jobId })}>Measure fairness</RunButton>
      <Failure message={error} />
      {result && (
        <div className="space-y-3">
          <p className="text-white font-medium">Fairness index {result.jainIndex.toFixed(2)} out of 1</p>
          <p className="text-sm text-slate-400">
            Jain&apos;s index: 1 means everyone carries the same burden. Average burden {result.meanBurden.toFixed(1)}, highest {result.maxBurden}.
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr><th className={th}>Teacher</th><th className={th}>Periods</th><th className={th}>Idle</th><th className={th}>Late</th><th className={th}>Extra days</th><th className={th}>Burden</th></tr></thead>
              <tbody>
                {result.faculty.map((f) => (
                  <tr key={f.facultyId} className="border-t border-slate-700">
                    <td className={td}>{names.get(f.facultyId) ?? "?"}</td>
                    <td className={td}>{f.periods}</td>
                    <td className={td}>{f.idlePeriods}</td>
                    <td className={td}>{f.latePeriods}</td>
                    <td className={td}>{f.extraDays}</td>
                    <td className={`${td} font-medium`}>{f.burden}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  )
}

export function TimetableAssurance({ sections, timetables, faculty, rooms }: Props) {
  const none = <div className={panel}><p className="text-sm text-slate-300">Generate and optimize a timetable first.</p></div>
  const has = timetables.length > 0
  return (
    <Tabs defaultValue="diagnose" className="space-y-4">
      <TabsList className="flex-wrap h-auto">
        <TabsTrigger value="diagnose">Will it fit?</TabsTrigger>
        <TabsTrigger value="stress">Stress test</TabsTrigger>
        <TabsTrigger value="repair">Repair</TabsTrigger>
        <TabsTrigger value="fairness">Fairness</TabsTrigger>
      </TabsList>
      <TabsContent value="diagnose">
        {sections.length > 0 ? <Diagnose sections={sections} /> : <div className={panel}><p className="text-sm text-slate-300">Add sections to your department first.</p></div>}
      </TabsContent>
      <TabsContent value="stress">{has ? <StressTest timetables={timetables} faculty={faculty} rooms={rooms} /> : none}</TabsContent>
      <TabsContent value="repair">{has ? <RepairTab timetables={timetables} faculty={faculty} rooms={rooms} /> : none}</TabsContent>
      <TabsContent value="fairness">{has ? <Fairness timetables={timetables} faculty={faculty} /> : none}</TabsContent>
    </Tabs>
  )
}

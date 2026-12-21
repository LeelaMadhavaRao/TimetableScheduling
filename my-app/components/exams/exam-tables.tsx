import { Fragment, type ReactNode } from "react"
import { readable, type ExamPaper, type ExamPlan } from "@/lib/exams"

const TABLE = "w-full min-w-[32rem] border-collapse text-left text-sm text-slate-200 print:min-w-0 print:text-black"
const CELL = "border border-slate-700 p-2 align-top print:border-black"
const HEAD = `${CELL} bg-slate-800 font-medium text-slate-300 print:bg-white print:text-black`

interface Props {
  plan: ExamPlan
  title: string
  /** Department view: seating and invigilators as well */
  full?: boolean
  move?: (paper: ExamPaper) => ReactNode
}

export function ExamTables({ plan, title, full, move }: Props) {
  const section = new Map(plan.sittings.flatMap((s) => s.rooms.flatMap((r) => r.seats.map((x): [string, string] => [x.sectionId, x.section]))))
  const papers = plan.papers
  const rows = plan.sittings
    .flatMap((s) => s.papers.map((key) => ({ s, paper: papers.find((p) => p.key === key) })))
    .filter((r): r is typeof r & { paper: ExamPaper } => !!r.paper)
  const unplaced = full ? papers.filter((p) => !plan.assign[p.key]) : []
  const duties = new Map<string, { name: string; items: string[] }>()
  if (full) {
    for (const s of plan.sittings) for (const r of s.rooms) for (const i of r.invigilators) {
      if (!duties.has(i.id)) duties.set(i.id, { name: i.name, items: [] })
      duties.get(i.id)!.items.push(`${readable(s.date)}${plan.sessions.length > 1 ? ` ${plan.sessions[s.session].name}` : ""}: ${r.name}`)
    }
  }
  const when = (n: number) => `${plan.sessions[n].start}–${plan.sessions[n].end}`

  return (
    <div className="space-y-8">
      <section>
        <h3 className="mb-2 text-lg font-semibold text-white print:text-black">{title}</h3>
        <div className="overflow-x-auto print:overflow-visible">
          <table className={TABLE}>
            <thead><tr>{["Date", "Time", "Paper", "Classes"].map((h) => <th key={h} scope="col" className={HEAD}>{h}</th>)}{move && <th scope="col" className={`${HEAD} print:hidden`}>Move to</th>}</tr></thead>
            <tbody>
              {rows.map(({ s, paper }) => (
                <tr key={paper.key}>
                  <td className={`${CELL} whitespace-nowrap font-medium text-white print:text-black`}>{readable(s.date)}</td>
                  <td className={`${CELL} whitespace-nowrap`}>{when(s.session)}</td>
                  <td className={CELL}>{paper.name} <span className="text-slate-400 print:text-black">{paper.code}</span></td>
                  <td className={CELL}>{paper.sectionIds.map((id) => section.get(id)).filter(Boolean).map((name, i, all) => <Fragment key={name}><span className="whitespace-nowrap">{name}{i < all.length - 1 && ","}</span> </Fragment>)}</td>
                  {move && <td className={`${CELL} print:hidden`}>{move(paper)}</td>}
                </tr>
              ))}
              {unplaced.map((p) => (
                <tr key={p.key} className="print:hidden"><td className={`${CELL} text-amber-200`} colSpan={2}>No date yet</td><td className={CELL}>{p.name} <span className="text-slate-400">{p.code}</span></td><td className={CELL}>{p.sectionIds.length} class{p.sectionIds.length === 1 ? "" : "es"}</td>{move && <td className={CELL}>{move(p)}</td>}</tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {full && plan.sittings.length > 0 && (
        <>
          <section className="print:break-before-page">
            <h3 className="mb-2 text-lg font-semibold text-white print:text-black">Seating and invigilators</h3>
            <div className="overflow-x-auto print:overflow-visible">
              <table className={TABLE}>
                <thead><tr>{["Date", "Room", "Seats", "Invigilator"].map((h) => <th key={h} scope="col" className={HEAD}>{h}</th>)}</tr></thead>
                <tbody>
                  {plan.sittings.flatMap((s) => s.rooms.map((r, i) => (
                    <tr key={`${s.date}${s.session}${r.id}`} className="break-inside-avoid">
                      {i === 0 && <td rowSpan={s.rooms.length} className={`${CELL} whitespace-nowrap font-medium text-white print:text-black`}>{readable(s.date)}<span className="block font-normal text-slate-400 print:text-black">{when(s.session)}</span></td>}
                      <td className={`${CELL} whitespace-nowrap`}>{r.name}</td>
                      <td className={CELL}>{r.seats.map((x) => <div key={x.paper + x.sectionId}>{x.section}: {x.first === x.last ? x.first : `${x.first} to ${x.last}`} <span className="text-slate-400 print:text-black">({x.count}) {plan.papers.find((p) => p.key === x.paper)?.code}</span></div>)}</td>
                      <td className={CELL}>{r.invigilators.map((x) => x.name).join(", ") || <span className="text-amber-200 print:text-black">Nobody yet</span>}</td>
                    </tr>
                  )))}
                </tbody>
              </table>
            </div>
          </section>
          <section className="print:break-before-page">
            <h3 className="mb-2 text-lg font-semibold text-white print:text-black">Duties of each invigilator</h3>
            <ul className="grid gap-2 text-sm sm:grid-cols-2 lg:grid-cols-3 print:grid-cols-2">
              {[...duties.values()].sort((a, b) => a.name.localeCompare(b.name)).map((d) => (
                <li key={d.name} className="break-inside-avoid rounded-md border border-slate-700 p-3 text-slate-300 print:border-black print:text-black"><span className="font-medium text-white print:text-black">{d.name}</span> ({d.items.length}){d.items.map((x) => <span key={x} className="block text-xs">{x}</span>)}</li>
              ))}
            </ul>
          </section>
        </>
      )}
    </div>
  )
}

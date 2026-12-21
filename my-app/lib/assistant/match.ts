// Level 1 of the assistant: common questions recognised by their words and answered by a tool,
// without the language model. Deliberately cautious: anything that asks why, compares, wants a
// change, follows up on an earlier answer or is not plain English goes to the model instead.
// Pure, so that it can be tested without a database.

export interface Plan {
  tool: string
  input: Record<string, unknown>
}

export interface Known {
  /** Today, YYYY-MM-DD in college time */
  today: string
  classes: string[]
  rooms: string[]
}

const DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]
const DAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]

// Words that need judgement, a change or several steps
const NEEDS_MODEL = /\b(why|how|should|could|would|can|cannot|can't|compare|better|best|suggest|recommend|move|swap|shift|change|replace|mark|assign|prepare|explain|what if|if|instead|and then|reason)\b/i
const flat = (s: string) => s.toLowerCase().replace(/[\s\-_.]+/g, "")

/** The day of the week named in the question, as an index from Monday */
export function dayIn(text: string): number | null {
  const m = /\b(mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)(day|nesday|sday|urday|rsday)?\b/i.exec(text)
  if (!m) return null
  return DAYS.findIndex((d) => d.startsWith(m[1].toLowerCase().slice(0, 3)))
}

/** "P3", "period 3", "3rd period" */
export function periodIn(text: string): number | null {
  const m = /\bp(?:eriod)?\s*(\d{1,2})\b/i.exec(text) ?? /\b(\d{1,2})(?:st|nd|rd|th)\s+period\b/i.exec(text)
  const n = m ? Number(m[1]) : NaN
  return n >= 1 && n <= 12 ? n : null
}

/** "60 seats", "at least 60", "for 70 students" */
export function seatsIn(text: string): number | null {
  const m = /\b(\d{2,3})\s*\+?\s*(?:seats?|students?|people|capacity)\b/i.exec(text) ?? /\b(?:at least|minimum|min\.?|more than)\s+(\d{2,3})\b/i.exec(text)
  return m ? Number(m[1]) : null
}

const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10)

/** The date a cover question is about: today, tomorrow, a weekday from today on, or written out */
export function dateIn(text: string, today: string): string {
  const iso = /\b(20\d\d-\d\d-\d\d)\b/.exec(text)
  if (iso) return iso[1]
  if (/\btomorrow\b/i.test(text)) return addDays(today, 1)
  if (/\byesterday\b/i.test(text)) return addDays(today, -1)
  const d = dayIn(text)
  if (d === null) return today
  const now = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7
  return addDays(today, (d - now + 7) % 7)
}

/** A known name written in the question, also as "CSE A" for "CSE-A" */
export function nameIn(text: string, names: string[]): string | null {
  const words = text.split(/[\s,?!;:()'"]+/).filter(Boolean)
  const wanted = new Map(names.map((n) => [flat(n), n]))
  let found: string | null = null
  for (let size = 3; size >= 1 && !found; size--) {
    for (let i = 0; i + size <= words.length && !found; i++) {
      const key = flat(words.slice(i, i + size).join(" "))
      if (key.length >= 2 && wanted.has(key)) found = wanted.get(key)!
    }
  }
  return found
}

// Questions whose answer must be picked out of a result or reasoned about. The app decides this
// itself: the model's own "explain" flag proved unreliable.
const NEEDS_EXPLAINING = /\b(why|how come|reason|compare|comparison|versus|vs|difference|which day|what day|which time|who teaches|who is teaching|which teacher teaches|teaches what|busiest|best|worst|better|should|advise|advice|recommend|explain|more than|less than|fewer|enough|instead)\b/i
// Common words of Hindi and Telugu written in English letters
const ROMANISED = /\b(ka|ki|ko|ke|hai|hain|kya|kaun|kaunse|kaunsa|kab|kahan|khaali|khali|mein|enti|emi|lo|undi|unda|ledu|evaru|ekkada|eppudu|ela|kavali)\b/i

/** True when a tool's result alone would not answer the question well */
export function needsExplaining(question: string): boolean {
  return NEEDS_EXPLAINING.test(question) || /[^\x00-\x7F–—‘’“”]/.test(question) || ROMANISED.test(question)
}

/** The tool that answers the question, or null when the question needs the language model */
export function matchQuestion(question: string, known: Known): Plan | null {
  const q = question.trim()
  // Long questions, other languages and anything needing judgement go to the model
  if (!q || q.length > 140 || /[^\x00-\x7F–—‘’“”]/.test(q) || NEEDS_MODEL.test(q)) return null
  // Follow-ups lean on the earlier answer ("and on Friday?", "is it free then?")
  if (/^(and|also|what about|same|then)\b/i.test(q) || /\b(it|that|those|them|there|then)\b/i.test(q)) return null
  const day = dayIn(q)
  const period = periodIn(q)
  const cls = nameIn(q, known.classes)
  const room = nameIn(q, known.rooms)

  if (/\b(work ?load|most periods|least periods|fewest periods|most classes|busiest teachers?|teaches (the )?most|teaches (the )?least)\b/i.test(q)) return { tool: "teacher_workload", input: {} }
  if (/\b(who is (away|absent|on leave)|needs? (a )?cover|cover (for )?(today|tomorrow)|absent (today|tomorrow)|on leave (today|tomorrow))\b/i.test(q)) return { tool: "day_report", input: { date: dateIn(q, known.today) } }

  const asksFree = /\b(free|available|empty|vacant|idle)\b/i.test(q)
  const asksWeek = /\b(time ?table|schedule|week|classes on|periods on)\b/i.test(q)
  if ((asksFree || asksWeek) && (cls || room)) {
    return { tool: "get_timetable", input: { kind: cls ? "class" : "room", name: cls ?? room, ...(day !== null ? { day: DAY_NAMES[day] } : {}) } }
  }
  if (asksFree && day !== null && period !== null) {
    if (/\b(rooms?|halls?|labs?|class ?rooms?)\b/i.test(q)) {
      const seats = seatsIn(q)
      const lab = /\blabs?\b/i.test(q) ? "lab" : null
      return { tool: "find_free", input: { kind: "room", day: DAY_NAMES[day], period, ...(seats ? { seats } : {}), ...(lab ? { room_type: lab } : {}) } }
    }
    if (/\b(teachers?|faculty|staff|lecturers?|who)\b/i.test(q)) return { tool: "find_free", input: { kind: "teacher", day: DAY_NAMES[day], period } }
  }
  if (!cls && !room && /\b(problems?|issues?|clash(es)?|conflicts?|broken|what to fix|anything wrong|errors?)\b/i.test(q)) return { tool: "find_problems", input: {} }
  if (/\b(overview|status|summary)\b/i.test(q)) return { tool: "overview", input: {} }
  return null
}

import { NextRequest, NextResponse } from "next/server"
import { answerLocally, chat, planLocally, type AssistantEvent, type ChatMessage } from "@/lib/assistant/chat"
import { Desk, QUICK, ToolProblem } from "@/lib/assistant/tools"
import { SETUP_027 } from "@/lib/college-server"
import { getCurrentDepartmentAdmin, getServiceClient, needsMigration } from "@/lib/server"

// The scheduling assistant. GET lists the timetables it can work on. POST { quick } answers a
// button directly; POST { messages } streams the answer, one JSON event a line: common questions are
// answered without the language model, the rest through Groq (see chat.ts for the three levels).

export const maxDuration = 120

const QUESTIONS_A_DAY = 60
const fail = (message: string, status: number) => NextResponse.json({ success: false, message }, { status })

export async function GET() {
  try {
    const admin = await getCurrentDepartmentAdmin()
    if (!admin) return fail("Only department administrators can use the assistant", 403)
    const desk = new Desk(admin, null)
    const [timetables, working] = await Promise.all([desk.timetables(), desk.working()])
    return NextResponse.json({ success: true, timetables, working: working?.id ?? null })
  } catch (error) {
    console.error("Assistant error:", error)
    return fail("The assistant could not be loaded", 500)
  }
}

/** Only text comes from the browser; what the tools said is looked up again for each question */
function readHistory(value: unknown): ChatMessage[] | null {
  if (!Array.isArray(value)) return null
  const all = value.slice(-16).filter((m) => ["user", "assistant"].includes(m?.role) && typeof m.text === "string" && m.text.trim())
  const list: ChatMessage[] = []
  for (const m of all) {
    const text = m.text.trim().slice(0, 4000)
    const last = list[list.length - 1]
    if (last?.role === m.role) last.text += `\n\n${text}`
    else if (last || m.role === "user") list.push({ role: m.role, text })
  }
  return list[list.length - 1]?.role === "user" ? list : null
}

export async function POST(request: NextRequest) {
  try {
    const admin = await getCurrentDepartmentAdmin()
    if (!admin) return fail("Only department administrators can use the assistant", 403)
    const body = await request.json()
    const desk = new Desk(admin, typeof body.jobId === "string" ? body.jobId : null)

    if (typeof body.quick === "string") {
      const ask = Object.hasOwn(QUICK, body.quick) ? QUICK[body.quick] : null
      if (!ask) return fail("Unknown question", 400)
      try {
        return NextResponse.json({ success: true, text: (await ask(desk)).text })
      } catch (error) {
        if (error instanceof ToolProblem) return NextResponse.json({ success: true, text: error.message })
        throw error
      }
    }

    const history = readHistory(body.messages)
    if (!history) return fail("Write a question", 400)
    // Level 1 needs no model, so it does not count towards the daily questions
    const plan = await planLocally(desk, history)
    const { data: asked, error } = plan ? { data: 0, error: null } : await getServiceClient().rpc("count_assistant_question", { p_user: admin.id })
    if (error) return needsMigration(error) || error.code === "PGRST202" ? fail(SETUP_027, 503) : fail("The assistant could not be started", 500)
    if (asked > QUESTIONS_A_DAY) return fail(`You have asked ${QUESTIONS_A_DAY} questions today. The buttons still work; questions are possible again tomorrow.`, 429)

    const encoder = new TextEncoder()
    const abort = new AbortController()
    const stream = new ReadableStream({
      async start(controller) {
        const send = (e: AssistantEvent) => {
          if (!abort.signal.aborted) controller.enqueue(encoder.encode(`${JSON.stringify(e)}\n`))
        }
        if (plan) await answerLocally(desk, plan, send)
        else await chat(desk, history, send, abort.signal)
        if (!abort.signal.aborted) controller.close()
      },
      // The person pressed Stop or left the page: do not go on paying for the answer
      cancel: () => abort.abort(),
    })
    return new NextResponse(stream, { headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store" } })
  } catch (error) {
    console.error("Assistant error:", error)
    return fail(error instanceof Error && error.name === "TimeoutError" ? "The solver took too long. Try again in a minute." : "Something went wrong. Please try again.", 500)
  }
}

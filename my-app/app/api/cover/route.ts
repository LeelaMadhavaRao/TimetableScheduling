import { NextRequest, NextResponse } from "next/server"
import { assignCover, loadCoverDay } from "@/lib/cover-server"
import { isIsoDate } from "@/lib/cover"
import { sendMail } from "@/lib/mailer"
import { getCurrentDepartmentAdmin, getServiceClient, needsMigration, type CurrentDepartmentAdmin } from "@/lib/server"
import { startOf } from "@/lib/week-view"
import { loadWeek } from "@/supabase/functions/_shared/supabase-context"

// Daily cover desk of a department. GET ?date= returns the day; POST changes it and returns
// the new day, so the page always shows what is stored.

const fail = (message: string, status: number, extra: object = {}) => NextResponse.json({ success: false, message, ...extra }, { status })
const MIGRATION = "Leave and cover need a one-time database update. Run scripts/025_editor_cover_sharing.sql in the Supabase SQL editor."

const failure = (error: unknown) => {
  console.error("Cover error:", error)
  if (needsMigration(error as { code?: string; message: string })) return fail(MIGRATION, 503, { needsSetup: true })
  return fail(error instanceof Error ? error.message : "The cover desk could not be loaded", 500)
}

export async function GET(request: NextRequest) {
  try {
    const admin = await getCurrentDepartmentAdmin()
    if (!admin) return fail("Only department administrators can arrange cover", 403)
    const date = request.nextUrl.searchParams.get("date")
    if (!isIsoDate(date)) return fail("Choose a date", 400)
    return NextResponse.json({ success: true, ...(await loadCoverDay(getServiceClient(), admin, date)) })
  } catch (error) {
    return failure(error)
  }
}

/** A department may record absences for its own teachers and for anyone teaching its classes */
async function mayManage(db: ReturnType<typeof getServiceClient>, admin: CurrentDepartmentAdmin, facultyId: string): Promise<boolean> {
  const { data: f } = await db.from("faculty").select("id, department_id").eq("id", facultyId).eq("college_id", admin.collegeId).maybeSingle()
  if (!f) return false
  if (f.department_id === admin.departmentId) return true
  const { data } = await db.from("committed_timetable").select("id").eq("department_id", admin.departmentId).eq("faculty_id", facultyId).limit(1)
  return !!data && data.length > 0
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

export async function POST(request: NextRequest) {
  try {
    const admin = await getCurrentDepartmentAdmin()
    if (!admin) return fail("Only department administrators can arrange cover", 403)
    const db = getServiceClient()
    const body = await request.json()
    const { date } = body
    if (!isIsoDate(date)) return fail("Choose a date", 400)
    let message = ""

    if (body.action === "absent") {
      const { facultyId, startPeriod = null, endPeriod = null } = body
      const to = body.to ?? date
      const periods = [startPeriod, endPeriod]
      if (!isIsoDate(to) || to < date) return fail("The last day must be on or after the first", 400)
      if (!periods.every((p) => p === null) && !(periods.every((p) => Number.isInteger(p) && p >= 1 && p <= 12) && startPeriod <= endPeriod)) return fail("Choose valid periods", 400)
      if (typeof facultyId !== "string" || !(await mayManage(db, admin, facultyId))) return fail("Choose a teacher of your department or one who teaches your classes", 400)
      const { error } = await db.from("faculty_leaves").insert({
        college_id: admin.collegeId, faculty_id: facultyId, from_date: date, to_date: to, start_period: startPeriod, end_period: endPeriod,
        reason: String(body.reason || "").slice(0, 300) || null, status: "approved", decided_by: admin.id, decided_at: new Date().toISOString(),
      })
      if (error) throw error
      message = "Absence recorded"
    } else if (body.action === "decide" || body.action === "present") {
      const { data: leave, error } = await db.from("faculty_leaves").select("*").eq("id", String(body.leaveId)).eq("college_id", admin.collegeId).maybeSingle()
      if (error) throw error
      if (!leave || !(await mayManage(db, admin, leave.faculty_id))) return fail("This leave was not found", 404)
      if (body.action === "decide") {
        const { error: e } = await db
          .from("faculty_leaves")
          .update({ status: body.approve === true ? "approved" : "rejected", decided_by: admin.id, decided_at: new Date().toISOString() })
          .eq("id", leave.id)
          .eq("status", "pending")
        if (e) throw e
        message = body.approve === true ? "Leave approved" : "Leave declined"
      } else {
        // Back at work: the absence goes, and so do covers that are no longer needed
        const { error: e } = await db.from("faculty_leaves").delete().eq("id", leave.id)
        if (e) throw e
        const { error: e2 } = await db.from("cover_assignments").delete().eq("absent_faculty_id", leave.faculty_id).gte("cover_date", leave.from_date).lte("cover_date", leave.to_date)
        if (e2) throw e2
        message = "Absence removed, with its covers"
      }
    } else if (body.action === "assign") {
      const day = await loadCoverDay(db, admin, date)
      const need = day.needs.find((n) => n.key === body.key)
      if (!need) return fail("This class no longer needs cover", 409)
      if (need.cover) return fail("This class already has cover. Remove it first.", 409)
      const pick = need.suggestions.find((s) => s.facultyId === body.facultyId)
      if (!pick) return fail("That teacher is no longer free then", 409)
      const error = await assignCover(db, admin, date, need, pick.facultyId)
      if (error) return fail(error, 409)
      message = `${pick.name} covers ${need.subjectCode} for ${need.sectionName}`
    } else if (body.action === "assignAll") {
      let done = 0
      let day = await loadCoverDay(db, admin, date)
      // Every choice changes who is free and who has covered most, so the day is ranked again each time.
      // Classes with the fewest candidates go first.
      for (;;) {
        const next = day.needs.filter((n) => !n.cover && n.suggestions.length > 0).sort((a, b) => a.suggestions.length - b.suggestions.length)[0]
        if (!next) break
        const error = await assignCover(db, admin, date, next, next.suggestions[0].facultyId)
        if (error) return fail(error, 409)
        done++
        day = await loadCoverDay(db, admin, date)
      }
      const open = day.needs.filter((n) => !n.cover).length
      message = `${done} class${done === 1 ? "" : "es"} covered${open > 0 ? `. Nobody is free for ${open}` : ""}`
    } else if (body.action === "unassign") {
      const { error } = await db.from("cover_assignments").delete().eq("id", String(body.coverId)).eq("department_id", admin.departmentId)
      if (error) throw error
      message = "Cover removed"
    } else if (body.action === "notify") {
      const day = await loadCoverDay(db, admin, date)
      const waiting = day.needs.filter((n) => n.cover && !n.cover.notified)
      const ids = [...new Set(waiting.map((n) => n.cover!.facultyId))]
      if (ids.length === 0) return fail("Everyone has been told already", 409)
      const { data: people, error } = await db.from("faculty").select("id, name, email").in("id", ids)
      if (error) throw error
      const shown = new Date(`${date}T00:00:00Z`).toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" })
      const week = await loadWeek(db, admin.collegeId)
      const told: string[] = []
      const problems: string[] = []
      for (const person of people || []) {
        const mine = waiting.filter((n) => n.cover!.facultyId === person.id)
        if (!person.email) {
          problems.push(`${person.name} has no email address`)
          continue
        }
        const lines = mine.map((n) => `P${n.startPeriod}${n.endPeriod > n.startPeriod ? `-${n.endPeriod}` : ""} (${startOf(week, n.startPeriod)}): ${n.subjectName}, ${n.sectionName}, room ${n.roomName}, for ${n.absentName}`)
        const result = await sendMail({
          to: person.email,
          subject: `Cover on ${shown}: ${mine.length} class${mine.length === 1 ? "" : "es"}`,
          text: `Dear ${person.name},\n\nPlease cover on ${shown}:\n\n${lines.join("\n")}\n\n${admin.departmentName} department`,
          html: `<p>Dear ${escapeHtml(person.name)},</p><p>Please cover on ${shown}:</p><ul>${lines.map((l) => `<li>${escapeHtml(l)}</li>`).join("")}</ul><p>${escapeHtml(admin.departmentName)} department</p>`,
        })
        if (!result.sent) {
          problems.push(`${person.name}: ${result.error}`)
          continue
        }
        told.push(person.name)
        await db.from("cover_assignments").update({ notified_at: new Date().toISOString() }).in("id", mine.map((n) => n.cover!.id))
      }
      message = [told.length > 0 ? `Emailed ${told.join(", ")}` : "", ...problems].filter(Boolean).join(". ")
      if (told.length === 0) return fail(message, 502)
    } else {
      return fail("Unknown action", 400)
    }

    return NextResponse.json({ success: true, message, ...(await loadCoverDay(db, admin, date)) })
  } catch (error) {
    return failure(error)
  }
}

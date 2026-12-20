import { NextRequest, NextResponse } from "next/server"
import { getServiceClient } from "@/lib/server"
import { getRequestSession } from "@/lib/api-session"
import { getEditableJob, getJobSlots } from "@/lib/editor-server"

// Publishing makes a department's timetable binding: its faculty and room periods become
// occupied time for every other department of the college (see committed_timetable and
// publish_timetable_job in scripts/021_college_department_hierarchy.sql).
export async function POST(request: NextRequest) {
  try {
    const supabase = getServiceClient()
    const session = await getRequestSession(request, ['department_admin'])
    if (!session) {
      return NextResponse.json({ success: false, message: "Only department administrators can publish timetables" }, { status: 403 })
    }

    const { jobId, allowWarnings } = await request.json()
    if (!jobId) return NextResponse.json({ success: false, message: "Job ID is required" }, { status: 400 })

    const { data: admin } = await supabase
      .from('department_admins')
      .select('department_id')
      .eq('id', session.userId)
      .single()

    const { data: job } = await supabase
      .from('timetable_jobs')
      .select('id, department_id, status, metrics')
      .eq('id', jobId)
      .maybeSingle()

    if (!job || !admin || job.department_id !== admin.department_id) {
      return NextResponse.json({ success: false, message: "Timetable not found in your department" }, { status: 404 })
    }

    // Double bookings can never be published; other rule breaks need explicit confirmation
    const hard = job.metrics?.final?.hard
    if (hard?.criticalViolations > 0) {
      return NextResponse.json(
        { success: false, message: `This timetable double-books ${hard.criticalViolations} period(s) and cannot be published.` },
        { status: 409 }
      )
    }
    if (!hard && !allowWarnings) {
      return NextResponse.json(
        { success: false, requiresConfirmation: true, message: "This run has no recorded constraint check. Publish anyway?" },
        { status: 409 }
      )
    }
    if (hard?.totalViolations > 0 && !allowWarnings) {
      return NextResponse.json(
        {
          success: false,
          requiresConfirmation: true,
          message: `This timetable breaks ${hard.totalViolations} scheduling rule(s) (missing periods, faculty availability, daily subject limit or calendar rules). Publish anyway?`,
        },
        { status: 409 }
      )
    }

    // A version that was replaced gave up its classes: put them back from the copy kept then
    const stored = await getEditableJob(supabase, { departmentId: admin.department_id }, jobId)
    if (stored && !stored.is_published) {
      const { count } = await supabase.from('timetable_optimized').select('id', { count: 'exact', head: true }).eq('job_id', jobId)
      const slots = await getJobSlots(supabase, stored)
      if (slots.length > (count ?? 0)) {
        const { error: clearError } = await supabase.from('timetable_optimized').delete().eq('job_id', jobId)
        const { error: restoreError } = clearError ? { error: clearError } : await supabase.from('timetable_optimized').insert(slots.map((slot) => ({ ...slot, job_id: jobId })))
        if (restoreError) {
          console.error("Restore error:", restoreError)
          const message = restoreError.code === '23503'
            ? "A teacher, room, class or subject of this version has been deleted since. Open it in the editor, change one class to start a new draft, then publish that."
            : restoreError.message
          return NextResponse.json({ success: false, message }, { status: 409 })
        }
      }
    }

    const { data, error } = await supabase.rpc('publish_timetable_job', { p_job_id: jobId })
    if (error) {
      console.error("Publish error:", error)
      return NextResponse.json({ success: false, message: error.message }, { status: 500 })
    }

    const result = data as { success: boolean; message: string }
    return NextResponse.json(result, { status: result.success ? 200 : 409 })
  } catch (error) {
    console.error("Publish timetable error:", error)
    return NextResponse.json({ success: false, message: "Internal server error" }, { status: 500 })
  }
}

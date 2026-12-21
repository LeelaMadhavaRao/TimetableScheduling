import { NextRequest, NextResponse } from "next/server"
import { closedDates } from "@/lib/college-days"
import { loadShared } from "@/lib/share-server"
import { owners, safeName, slotsOf, toCalendar, type By } from "@/lib/timetable-export"

// Calendar subscription for one class or teacher of a shared timetable. Calendar apps fetch
// it again on their own schedule, so a newly published timetable appears without a new link.
export async function GET(request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  try {
    const shared = await loadShared((await params).token)
    const by = request.nextUrl.searchParams.get("by") as By
    if (!shared || !["section", "faculty", "classroom"].includes(by)) return new NextResponse("This calendar link is not active", { status: 404 })
    const owner = owners(shared.slots, by).find((o) => o.id === request.nextUrl.searchParams.get("id"))
    if (!owner) return new NextResponse("There is no published timetable here", { status: 404 })
    const own = slotsOf(shared.slots, by, owner.id)
    const name = owner.name
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" })
    return new NextResponse(toCalendar(own, by, `${name} timetable`, today, { week: shared.week, closed: closedDates(shared.days) }), {
      headers: { "Content-Type": "text/calendar; charset=utf-8", "Content-Disposition": `inline; filename="${safeName(name)}.ics"`, "Cache-Control": "public, max-age=900" },
    })
  } catch (error) {
    console.error("Calendar feed error:", error)
    return new NextResponse("The calendar could not be loaded", { status: 500 })
  }
}

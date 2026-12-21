import { NextRequest, NextResponse } from "next/server"
import { SETUP_027 } from "@/lib/college-server"
import { loadGroupsData, readGroup } from "@/lib/groups-server"
import { getCurrentDepartmentAdmin, getServiceClient, needsMigration } from "@/lib/server"

// Lab batches and combined classes of a department.
//   POST { action: "save", group }   creates or changes a group      DELETE ?id=   removes one
// Timetables already made do not change; the editor and the next generation use the new group.

const fail = (message: string, status: number) => NextResponse.json({ success: false, message }, { status })
const failure = (error: unknown) => {
  if (needsMigration(error as { code?: string; message: string })) return fail(SETUP_027, 503)
  console.error("Groups error:", error)
  return fail("The groups could not be loaded or changed", 500)
}

export async function GET() {
  try {
    const admin = await getCurrentDepartmentAdmin()
    if (!admin) return fail("Only department administrators can manage groups", 403)
    return NextResponse.json({ success: true, ...(await loadGroupsData(getServiceClient(), admin)) })
  } catch (error) {
    return failure(error)
  }
}

export async function POST(request: NextRequest) {
  try {
    const admin = await getCurrentDepartmentAdmin()
    if (!admin) return fail("Only department administrators can manage groups", 403)
    const db = getServiceClient()
    const body = await request.json()
    const data = await loadGroupsData(db, admin)
    const old = data.groups.find((g) => g.id === (body.group?.id ?? body.id))
    let result: { error: { message: string } | null }
    if (body.action === "save") {
      const read = readGroup(body.group, data)
      if ("message" in read) return fail(read.message, 400)
      const g = read.group
      if (g.id && !old) return fail("This group no longer exists. Reload the page.", 404)
      const row = { kind: g.kind, name: g.name, section_ids: g.sectionIds, sessions: g.sessions, length: g.length, batches: g.batches, options: g.options }
      result = old ? await db.from("class_groups").update(row).eq("id", old.id) : await db.from("class_groups").insert({ ...row, college_id: admin.collegeId, department_id: admin.departmentId })
    } else return fail("Unknown action", 400)
    if (result.error) throw result.error
    return NextResponse.json({ success: true, ...(await loadGroupsData(db, admin)) })
  } catch (error) {
    return failure(error)
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const admin = await getCurrentDepartmentAdmin()
    if (!admin) return fail("Only department administrators can manage groups", 403)
    const db = getServiceClient()
    const { error } = await db.from("class_groups").delete().eq("id", request.nextUrl.searchParams.get("id") || "").eq("department_id", admin.departmentId)
    if (error) throw error
    return NextResponse.json({ success: true, ...(await loadGroupsData(db, admin)) })
  } catch (error) {
    return failure(error)
  }
}

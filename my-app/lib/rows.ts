import { getSupabaseBrowserClient } from "@/lib/client"

const USED_AS = { faculty: "faculty_id", classrooms: "classroom_id", sections: "section_id", subjects: "subject_id" } as const

/**
 * Asks, then deletes one teacher, room, class or subject. Its classes disappear from every
 * timetable with it, so the question says how many published ones are affected.
 */
export async function confirmAndDelete(table: keyof typeof USED_AS, id: string, name: string): Promise<{ deleted: boolean; error: string | null }> {
  const supabase = getSupabaseBrowserClient()
  const { count, error: countError } = await supabase.from("committed_timetable").select("id", { count: "exact", head: true }).eq(USED_AS[table], id)
  const used = countError
    ? "\n\nCould not check whether published timetables use it. Any classes it has there are removed too."
    : count
      ? `\n\nIt is used by ${count} class${count === 1 ? "" : "es"} in published timetables. ${count === 1 ? "That class is" : "Those classes are"} removed from the timetable too.`
      : ""
  if (!confirm(`Delete ${name}? This cannot be undone.${used}`)) return { deleted: false, error: null }
  const { error } = await supabase.from(table).delete().eq("id", id)
  return error ? { deleted: false, error: `${name} was not deleted: ${error.message}` } : { deleted: true, error: null }
}

/** A readable reason why a row could not be saved */
export const saveError = (error: { code?: string; message: string }, duplicate: string): string => (error.code === "23505" ? duplicate : error.message)

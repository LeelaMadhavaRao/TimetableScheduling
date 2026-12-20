import { getServiceClient, getSupabaseServerClient, requireCollegeAdminId } from "@/lib/server"
import { FacultyList } from "@/components/faculty-list"
import { FacultyDialog } from "@/components/faculty-dialog"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Users, ArrowLeft, FileSpreadsheet, Info } from "lucide-react"
import Link from "next/link"
import ClickSpark from "@/components/ClickSpark"

export default async function FacultyPage() {
  const supabase = await getSupabaseServerClient()
  const collegeId = await requireCollegeAdminId()

  // The college admin maintains every faculty member of the college, across departments
  const { data: faculty, error } = await getServiceClient() // includes phone and email, which the browser key cannot read
    .from("faculty")
    .select("*, departments(name, code)")
    .eq("college_id", collegeId)
    .order("name")
  const { data: departments } = await supabase.from("departments").select("*").eq("college_id", collegeId).order("name")

  if (error) {
    console.error("[v0] Error fetching faculty:", error)
  }

  return (
    <div className="space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-500">
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
        <div className="space-y-1 flex-1">
          <div className="flex items-center gap-3">
            <Link href="/college">
              <ClickSpark sparkColor="#6366f1" sparkSize={10} sparkRadius={15} sparkCount={8} duration={400}>
                <Button
                  variant="ghost"
                  size="icon"
                  className="hover:bg-primary/10 transition-all duration-200 hover:scale-105"
                >
                  <ArrowLeft className="w-5 h-5" />
                </Button>
              </ClickSpark>
            </Link>
            <div>
              <h1 className="text-2xl sm:text-3xl font-bold text-white mb-1">
                Faculty Management
              </h1>
              <p className="text-slate-300">All faculty of the college, their availability and the periods departments have already booked</p>
            </div>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="outline"><Link href="/college/import?what=teachers"><FileSpreadsheet />Import from Excel</Link></Button>
          <FacultyDialog departments={departments || []} />
        </div>
      </div>

      <Card className="bg-slate-800/50 border-slate-700 backdrop-blur-xl shadow-lg hover:shadow-xl transition-all duration-300 hover:border-blue-500/50">
        <CardHeader className="bg-gradient-to-r from-blue-500/10 to-transparent">
          <div className="flex items-center gap-2">
            <div className="p-2 rounded-lg bg-blue-500/20">
              <Users className="w-5 h-5 text-blue-400" />
            </div>
            <div className="flex-1">
              <CardTitle className="flex items-center gap-2 text-white">
                Faculty Members
                <span className="text-sm font-normal text-slate-400">
                  ({faculty?.length || 0} total)
                </span>
              </CardTitle>
              <CardDescription className="flex items-center gap-1 mt-1 text-slate-300">
                <Info className="w-3 h-3" />
                Add faculty with codes, departments, and time slot availability
              </CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          <FacultyList faculty={faculty || []} departments={departments || []} />
        </CardContent>
      </Card>
    </div>
  )
}

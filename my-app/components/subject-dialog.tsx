"use client"

import type React from "react"

import { useState, useEffect } from "react"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Checkbox } from "@/components/ui/checkbox"
import { Plus } from "lucide-react"
import type { Subject, Department, Faculty } from "@/lib/database"
import { getSupabaseBrowserClient } from "@/lib/client"
import { saveError } from "@/lib/rows"
import { useWeek } from "@/components/use-week"
import { useRouter } from "next/navigation"
import { useAuth } from "@/contexts/AuthContext"
import { getUserScope } from "@/lib/auth"

interface SubjectDialogProps {
  subject?: Subject & { subject_faculty?: { faculty: Faculty }[] }
  departments: Department[]
  faculty: Faculty[]
  trigger?: React.ReactNode
}

export function SubjectDialog({ subject, departments, faculty, trigger }: SubjectDialogProps) {
  const week = useWeek()
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [formData, setFormData] = useState({
    code: subject?.code || "",
    name: subject?.name || "",
    subject_type: subject?.subject_type || "theory",
    periods_per_week: subject?.periods_per_week || 3,
    block_length: subject?.subject_type === "lab" ? subject.block_length || subject.periods_per_week : 3,
    department_id: subject?.department_id || (departments.length === 1 ? departments[0].id : ""),
  })
  const [selectedFaculty, setSelectedFaculty] = useState<string[]>([])
  const [facultySearch, setFacultySearch] = useState("")
  const router = useRouter()
  const { user, role } = useAuth()
  const { collegeId } = getUserScope(user, role)

  useEffect(() => {
    if (subject && open) {
      const facultyIds = subject.subject_faculty?.map((sf) => sf.faculty.id) || []
      setSelectedFaculty(facultyIds)
    }
  }, [subject, open])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setLoading(true)

    const supabase = getSupabaseBrowserClient()

    if (!subject && !collegeId) {
      alert("Your session is still loading. Please try again in a moment.")
      setLoading(false)
      return
    }
    // A lab is stored as weekly periods plus the length of one session
    const { block_length, ...fields } = formData
    const split = fields.subject_type === "lab" && block_length < fields.periods_per_week
    const payload = {
      ...fields, department_id: fields.department_id || null,
      // Left out when it never applied, so this also works before scripts/027
      ...(split || subject?.block_length ? { block_length: split ? block_length : null } : {}),
    }
    let subjectId = subject?.id

    if (subject) {
      const { error } = await supabase.from("subjects").update(payload).eq("id", subject.id)
      if (error) {
        alert(saveError(error, "A subject with this code already exists in your college"))
        setLoading(false)
        return
      }
    } else {
      const insertData = { ...payload, college_id: collegeId, created_by: user?.id ?? null }
      const { data, error } = await supabase.from("subjects").insert(insertData).select().single()
      if (error) {
        alert(saveError(error, "A subject with this code already exists in your college"))
        setLoading(false)
        return
      }
      subjectId = data.id
    }

    // Update faculty assignments
    const { error: clearError } = await supabase.from("subject_faculty").delete().eq("subject_id", subjectId)
    if (clearError) {
      alert("Subject saved, but updating its faculty failed: " + clearError.message)
      setLoading(false)
      return
    }

    if (selectedFaculty.length > 0) {
      const assignments = selectedFaculty.map((fid) => ({
        subject_id: subjectId,
        faculty_id: fid,
      }))
      const { error: assignError } = await supabase.from("subject_faculty").insert(assignments)
      if (assignError) {
        alert("Subject saved, but assigning its faculty failed: " + assignError.message)
        setLoading(false)
        return
      }
    }

    setOpen(false)
    setLoading(false)
    router.refresh()
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        {trigger || (
          <Button>
            <Plus className="w-4 h-4 mr-2" />
            Add Subject
          </Button>
        )}
      </DialogTrigger>
      <DialogContent className="sm:max-w-[550px]">
        <form onSubmit={handleSubmit}>
          <DialogHeader>
            <DialogTitle>{subject ? "Edit Subject" : "Add Subject"}</DialogTitle>
            <DialogDescription>
              {subject ? "Update subject details" : "Add a new subject with faculty assignments"}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-4 max-h-[60vh] overflow-y-auto">
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-2">
                <Label htmlFor="code" className="text-white">Subject Code *</Label>
                <Input
                  id="code"
                  placeholder="e.g., JAVA-IT"
                  value={formData.code}
                  onChange={(e) => setFormData({ ...formData, code: e.target.value.toUpperCase() })}
                  required
                />
                <p className="text-xs text-slate-400">
                  💡 Include department code as suffix (e.g., JAVA-IT, CS101-CSE)
                </p>
              </div>
              <div className="space-y-2">
                <Label htmlFor="type" className="text-white">Type *</Label>
                <Select
                  value={formData.subject_type}
                  onValueChange={(value: "theory" | "lab") => {
                    setFormData({ 
                      ...formData, 
                      subject_type: value,
                      block_length: week.rules.labPeriods,
                      periods_per_week: value === "lab" ? week.rules.labPeriods : formData.periods_per_week,
                    })
                  }}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="theory">Theory</SelectItem>
                    <SelectItem value="lab">Lab</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="name" className="text-white">Subject Name *</Label>
              <Input
                id="name"
                placeholder="e.g., Data Structures"
                value={formData.name}
                onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                required
              />
            </div>
            {formData.subject_type === "theory" ? (
              <div className="space-y-2">
                <Label htmlFor="periods" className="text-white">Periods per Week *</Label>
                <Input
                  id="periods"
                  type="number"
                  min="1"
                  max="20"
                  value={formData.periods_per_week}
                  onChange={(e) => setFormData({ ...formData, periods_per_week: Number.parseInt(e.target.value) || 0 })}
                  required
                />
                <p className="text-xs text-slate-400">Number of theory periods per week</p>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-2">
                  <Label htmlFor="block" className="text-white">Periods per session *</Label>
                  <Input
                    id="block" type="number" min="1" max={week.periods.length} required value={formData.block_length}
                    onChange={(e) => {
                      const sessions = Math.max(1, Math.round(formData.periods_per_week / (formData.block_length || 1)))
                      const block = Number.parseInt(e.target.value) || 0
                      setFormData({ ...formData, block_length: block, periods_per_week: block * sessions })
                    }}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="sessions" className="text-white">Sessions per week *</Label>
                  <Input
                    id="sessions" type="number" min="1" max="6" required value={Math.round(formData.periods_per_week / (formData.block_length || 1)) || 1}
                    onChange={(e) => setFormData({ ...formData, periods_per_week: (Number.parseInt(e.target.value) || 1) * formData.block_length })}
                  />
                </div>
                <p className="col-span-2 text-xs text-slate-400">
                  One session is an unbroken block. Sessions of the same lab go on different days. To split a class into batches, use Groups.
                </p>
              </div>
            )}
            <div className="space-y-2">
              <Label htmlFor="department" className="text-white">Department</Label>
              <Select
                value={formData.department_id}
                onValueChange={(value) => setFormData({ ...formData, department_id: value })}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Select department" />
                </SelectTrigger>
                <SelectContent>
                  {departments.map((dept) => (
                    <SelectItem key={dept.id} value={dept.id}>
                      {dept.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label className="text-white">Assigned Faculty (e.g., JAVA - KSR)</Label>
              <Input
                type="text"
                placeholder="Search faculty by name or code..."
                value={facultySearch}
                onChange={(e) => setFacultySearch(e.target.value)}
                className="mb-2"
              />
              <div className="border border-slate-600 rounded-md p-3 space-y-2 max-h-48 overflow-y-auto bg-slate-700/30">
                {faculty
                  .filter((f) => {
                    const query = facultySearch.toLowerCase()
                    return (
                      f.name.toLowerCase().includes(query) ||
                      f.code.toLowerCase().includes(query)
                    )
                  })
                  .map((f) => (
                    <div key={f.id} className="flex items-center space-x-2">
                      <Checkbox
                        id={f.id}
                        checked={selectedFaculty.includes(f.id)}
                        onCheckedChange={(checked) => {
                          if (checked) {
                            setSelectedFaculty([...selectedFaculty, f.id])
                          } else {
                            setSelectedFaculty(selectedFaculty.filter((id) => id !== f.id))
                          }
                        }}
                      />
                      <label htmlFor={f.id} className="text-sm cursor-pointer text-white">
                        {f.name} ({f.code})
                      </label>
                    </div>
                  ))}
                {faculty.filter((f) => {
                  const query = facultySearch.toLowerCase()
                  return f.name.toLowerCase().includes(query) || f.code.toLowerCase().includes(query)
                }).length === 0 && (
                  <p className="text-sm text-slate-400 text-center py-2">
                    No faculty found matching "{facultySearch}"
                  </p>
                )}
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={loading}>
              {loading ? "Saving..." : subject ? "Update" : "Create"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

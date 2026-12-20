"use client"

import { useState, useEffect } from "react"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Input } from "@/components/ui/input"
import { Edit, Trash2, BookOpen, Search } from "lucide-react"
import type { Section, Department, Subject, Faculty } from "@/lib/database"
import { SectionDialog } from "./section-dialog"
import { SectionSubjectsDialog } from "./section-subjects-dialog"
import { confirmAndDelete } from "@/lib/rows"

interface SectionWithDetails extends Section {
  departments?: Department | null
  section_subjects?: { id: string; section_id: string; subject_id: string; faculty_id: string }[]
}

interface SubjectWithFaculty extends Subject {
  subject_faculty?: { faculty: Faculty }[]
}

interface SectionListProps {
  sections: SectionWithDetails[]
  departments: Department[]
  subjects: SubjectWithFaculty[]
}

export function SectionList({ sections: initialSections, departments, subjects }: SectionListProps) {
  const [sections, setSections] = useState(initialSections)
  // Pick up rows added/edited elsewhere when the server re-renders (router.refresh)
  useEffect(() => setSections(initialSections), [initialSections])
  const [selectedSection, setSelectedSection] = useState<SectionWithDetails | null>(null)
  const [showSubjects, setShowSubjects] = useState(false)
  const [searchQuery, setSearchQuery] = useState("")
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  const handleDelete = async (id: string, name: string) => {
    const { deleted, error } = await confirmAndDelete("sections", id, name)
    setErrorMsg(error)
    if (deleted) setSections((rows) => rows.filter((row) => row.id !== id))
  }

  // Filter sections based on search query
  const filteredSections = sections.filter((section) => {
    const query = searchQuery.toLowerCase()
    return (
      section.name.toLowerCase().includes(query) ||
      section.year_level.toString().includes(query) ||
      (section.departments?.name && section.departments.name.toLowerCase().includes(query))
    )
  })

  return (
    <div className="space-y-4">
      {/* Search Bar */}
      <div className="relative">
        <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 text-slate-400 w-4 h-4" />
        <Input
          type="text"
          placeholder="Search sections by name, year, or department..."
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          className="pl-10"
        />
      </div>

      {errorMsg && <p className="text-sm text-red-400">{errorMsg}</p>}

      {filteredSections.length === 0 ? (
        <div className="text-center py-12 text-slate-300">
          <p>{searchQuery ? "No sections found matching your search." : "No sections yet. Add your first section to get started."}</p>
        </div>
      ) : (
        <div className="rounded-md border border-slate-700 bg-slate-800/30">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Year</TableHead>
                <TableHead>Students</TableHead>
                <TableHead>Department</TableHead>
                <TableHead>Subjects</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filteredSections.map((section) => (
                <TableRow key={section.id}>
                  <TableCell className="font-medium text-white">{section.name}</TableCell>
                  <TableCell>
                    <Badge variant="outline">Year {section.year_level}</Badge>
                  </TableCell>
                  <TableCell>{section.student_count}</TableCell>
                  <TableCell>{section.departments?.name || "-"}</TableCell>
                  <TableCell>
                    <Badge variant="secondary">{section.section_subjects?.length || 0} subjects</Badge>
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex justify-end gap-2">
                      <Button
                        title="Subjects and teachers"
                        aria-label={`Subjects and teachers: ${section.name}`}
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          setSelectedSection(section)
                          setShowSubjects(true)
                        }}
                      >
                        <BookOpen className="w-4 h-4 " />
                      </Button>
                      <SectionDialog
                        section={section}
                        departments={departments}
                        trigger={
                          <Button title="Edit" aria-label={`Edit: ${section.name}`} variant="outline" size="sm">
                            <Edit className="w-4 h-4 " />
                          </Button>
                        }
                      />
                      <Button title="Delete" aria-label={`Delete: ${section.name}`} variant="outline" size="sm" onClick={() => handleDelete(section.id, section.name)}>
                        <Trash2 className="w-4 h-4 text-red-400" />
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      {selectedSection && showSubjects && (
        <SectionSubjectsDialog
          section={selectedSection}
          subjects={subjects}
          open={showSubjects}
          onOpenChange={setShowSubjects}
        />
      )}
    </div>
  )
}

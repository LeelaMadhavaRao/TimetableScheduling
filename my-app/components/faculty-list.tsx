"use client"

import { useState, useEffect } from "react"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Input } from "@/components/ui/input"
import { Edit, Trash2, Clock, Search } from "lucide-react"
import type { Faculty, Department } from "@/lib/database"
import { FacultyDialog } from "./faculty-dialog"
import { AvailabilityDialog } from "./availability-dialog"
import { confirmAndDelete } from "@/lib/rows"

interface FacultyWithDept extends Faculty {
  departments?: Department | null
}

interface FacultyListProps {
  faculty: FacultyWithDept[]
  departments: Department[]
}

export function FacultyList({ faculty: initialFaculty, departments }: FacultyListProps) {
  const [faculty, setFaculty] = useState(initialFaculty)
  // Pick up rows added/edited elsewhere when the server re-renders (router.refresh)
  useEffect(() => setFaculty(initialFaculty), [initialFaculty])
  const [selectedFaculty, setSelectedFaculty] = useState<FacultyWithDept | null>(null)
  const [showAvailability, setShowAvailability] = useState(false)
  const [searchQuery, setSearchQuery] = useState("")
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  const handleDelete = async (id: string, name: string) => {
    const { deleted, error } = await confirmAndDelete("faculty", id, name)
    setErrorMsg(error)
    if (deleted) setFaculty((rows) => rows.filter((row) => row.id !== id))
  }

  // Filter faculty based on search query
  const filteredFaculty = faculty.filter((member) => {
    const query = searchQuery.toLowerCase()
    return (
      member.name.toLowerCase().includes(query) ||
      member.code.toLowerCase().includes(query) ||
      (member.email && member.email.toLowerCase().includes(query)) ||
      (member.departments?.name && member.departments.name.toLowerCase().includes(query))
    )
  })

  return (
    <div className="space-y-4">
      {/* Search Bar */}
      <div className="relative">
        <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 text-slate-400 w-4 h-4" />
        <Input
          type="text"
          placeholder="Search faculty by name, code, email, or department..."
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          className="pl-10"
        />
      </div>

      {errorMsg && <p className="text-sm text-red-400">{errorMsg}</p>}

      {filteredFaculty.length === 0 ? (
        <div className="text-center py-12 text-slate-300">
          <p>{searchQuery ? "No faculty members found matching your search." : "No faculty members yet. Add your first faculty member to get started."}</p>
        </div>
      ) : (
        <div className="rounded-md border border-slate-700 bg-slate-800/30">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Code</TableHead>
                <TableHead>Name</TableHead>
                <TableHead>Email</TableHead>
                <TableHead>Department</TableHead>
                <TableHead>Phone</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filteredFaculty.map((member) => (
                <TableRow key={member.id}>
                  <TableCell>
                    <Badge variant="outline">{member.code}</Badge>
                  </TableCell>
                  <TableCell className="font-medium text-white">{member.name}</TableCell>
                  <TableCell>{member.email || "-"}</TableCell>
                  <TableCell>{member.departments?.name || "-"}</TableCell>
                  <TableCell>{member.phone || "-"}</TableCell>
                  <TableCell className="text-right">
                    <div className="flex justify-end gap-2">
                      <Button
                        title="Available times"
                        aria-label={`Available times: ${member.name}`}
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          setSelectedFaculty(member)
                          setShowAvailability(true)
                        }}
                      >
                        <Clock className="w-4 h-4" />
                      </Button>
                      <FacultyDialog
                        faculty={member}
                        departments={departments}
                        trigger={
                          <Button title="Edit" aria-label={`Edit: ${member.name}`} variant="outline" size="sm">
                            <Edit className="w-4 h-4" />
                          </Button>
                        }
                      />
                      <Button title="Delete" aria-label={`Delete: ${member.name}`} variant="outline" size="sm" onClick={() => handleDelete(member.id, member.name)}>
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

      {selectedFaculty && showAvailability && (
        <AvailabilityDialog faculty={selectedFaculty} open={showAvailability} onOpenChange={setShowAvailability} />
      )}
    </div>
  )
}

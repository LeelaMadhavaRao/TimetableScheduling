import type { NextRequest } from "next/server"
import { signIn } from "@/lib/login"

export const POST = (request: NextRequest) => signIn(request, "department_admin")

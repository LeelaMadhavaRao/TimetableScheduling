import { NextRequest, NextResponse } from "next/server"
import { getServiceClient } from "@/lib/server"
import { getRequestSession } from "@/lib/api-session"
import { generateRequestApprovedEmail } from "@/lib/email-templates"
import { appBaseUrl, sendMail } from "@/lib/mailer"

// Approve registration request
export async function POST(request: NextRequest) {
  try {
    const supabase = getServiceClient()

    const session = await getRequestSession(request, ['admin'])
    if (!session) {
      return NextResponse.json(
        { success: false, message: "Only system administrators can approve requests" },
        { status: 403 }
      )
    }

    const body = await request.json()
    const { requestId } = body

    if (!requestId) {
      return NextResponse.json(
        { success: false, message: "Request ID is required" },
        { status: 400 }
      )
    }

    // Call RPC function to approve request
    const { data, error } = await supabase.rpc(
      "approve_registration_request",
      {
        p_request_id: requestId,
        p_admin_id: session.userId
      }
    )

    if (error) {
      console.error("Approve request error:", error)
      return NextResponse.json(
        { success: false, message: error.message || "Failed to approve request" },
        { status: 500 }
      )
    }

    // Check if the RPC returned success
    if (data && typeof data === 'object' && 'success' in data && !data.success) {
      return NextResponse.json(data, { status: 400 })
    }

    // The account is created either way. The password is the one chosen at registration.
    const emailData = generateRequestApprovedEmail({
      name: data.name,
      username: data.username,
      loginUrl: `${appBaseUrl(request)}/login/college-admin`,
    })
    const { sent: emailSent } = await sendMail({ to: data.email, ...emailData })

    return NextResponse.json({
      success: true,
      message: emailSent
        ? `Approved. ${data.name} was told by email.`
        : `Approved, but the email could not be sent. Tell ${data.name} to sign in as "${data.username}" with the password chosen at registration.`,
      emailSent,
    })

  } catch (error) {
    console.error("Approve registration request error:", error)
    return NextResponse.json(
      { success: false, message: "Internal server error" },
      { status: 500 }
    )
  }
}

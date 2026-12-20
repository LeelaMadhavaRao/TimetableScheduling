import { NextRequest, NextResponse } from "next/server"
import { getServiceClient } from "@/lib/server"
import { getRequestSession } from "@/lib/api-session"
import { generateRequestRejectedEmail } from "@/lib/email-templates"
import { sendMail } from "@/lib/mailer"

// Reject registration request
export async function POST(request: NextRequest) {
  try {
    const supabase = getServiceClient()
    
    const session = await getRequestSession(request, ['admin'])
    if (!session) {
      return NextResponse.json(
        { success: false, message: "Only system administrators can reject requests" },
        { status: 403 }
      )
    }

    const body = await request.json()
    const { requestId, rejectionReason } = body

    if (!requestId) {
      return NextResponse.json(
        { success: false, message: "Request ID is required" },
        { status: 400 }
      )
    }

    if (!rejectionReason || rejectionReason.trim() === '') {
      return NextResponse.json(
        { success: false, message: "Rejection reason is required" },
        { status: 400 }
      )
    }

    // Get request details before rejecting (to get email)
    const { data: requestData } = await supabase
      .from('registration_requests')
      .select('full_name, email')
      .eq('id', requestId)
      .maybeSingle()

    // Call RPC function to reject request
    const { data, error } = await supabase.rpc(
      "reject_registration_request",
      {
        p_request_id: requestId,
        p_admin_id: session.userId,
        p_rejection_reason: rejectionReason
      }
    )

    if (error) {
      console.error("Reject request error:", error)
      return NextResponse.json(
        { success: false, message: error.message || "Failed to reject request" },
        { status: 500 }
      )
    }

    // Check if the RPC returned success
    if (data && typeof data === 'object' && 'success' in data && !data.success) {
      return NextResponse.json(data, { status: 400 })
    }

    const emailData = requestData && generateRequestRejectedEmail({ name: requestData.full_name, reason: rejectionReason })
    const emailSent = !!emailData && (await sendMail({ to: requestData.email, ...emailData })).sent

    return NextResponse.json({
      success: true,
      message: emailSent ? "Request rejected. The applicant was told by email." : "Request rejected, but the email could not be sent.",
      emailSent,
    })

  } catch (error) {
    console.error("Reject registration request error:", error)
    return NextResponse.json(
      { success: false, message: "Internal server error" },
      { status: 500 }
    )
  }
}

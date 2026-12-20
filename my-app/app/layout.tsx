import type React from "react"
import type { Metadata, Viewport } from "next"
import { Geist, Geist_Mono } from "next/font/google"
import { Analytics } from "@vercel/analytics/next"
import { AuthProvider } from "@/contexts/AuthContext"
import "./globals.css"

const geistSans = Geist({
  subsets: ["latin"],
  variable: "--font-geist-sans",
})

const geistMono = Geist_Mono({
  subsets: ["latin"],
  variable: "--font-geist-mono",
})

export const metadata: Metadata = {
  title: "Timetable Scheduling System",
  description: "Create, edit and share clash-free college timetables",
  generator: "v0.app",
  icons: { icon: "/icon.svg", apple: "/icon-512.png" },
  // Lets phones add the app to the home screen (see app/manifest.ts)
  appleWebApp: { capable: true, title: "Timetable", statusBarStyle: "black-translucent" },
}

export const viewport: Viewport = { themeColor: "#0f172a" }

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode
}>) {
  return (
    <html lang="en" className="dark">
      <body className={`${geistSans.variable} ${geistMono.variable} font-sans antialiased`}>
        <AuthProvider>
          {children}
        </AuthProvider>
        <Analytics />
      </body>
    </html>
  )
}

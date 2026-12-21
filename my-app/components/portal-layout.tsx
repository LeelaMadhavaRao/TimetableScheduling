"use client"

import type React from "react"
import Link from "next/link"
import { usePathname, useRouter } from "next/navigation"
import { Button } from "@/components/ui/button"
import { Calendar, Menu, X, ChevronRight, LogOut, Loader2, type LucideIcon } from "lucide-react"
import { useState, useEffect } from "react"
import { useAuth } from "@/contexts/AuthContext"
import { ROLE_HOME, ROLE_LOGIN, type UserRole } from "@/lib/auth"
import ClickSpark from "@/components/ClickSpark"
import { PasswordDialog } from "@/components/password-dialog"

export interface PortalNavItem {
  href: string
  label: string
  icon: LucideIcon
  highlight?: boolean
  /** Only in the phone menu; on a wide screen the logo leads there */
  menuOnly?: boolean
}

interface PortalLayoutProps {
  children: React.ReactNode
  role: Extract<UserRole, "college_admin" | "department_admin">
  homeHref: string
  navItems: PortalNavItem[]
  /** Second line under the product name, e.g. the college or department */
  subtitle?: string | null
  displayName?: string | null
}

// Shared shell for the college and department administrator portals
export function PortalLayout({ children, role, homeHref, navItems, subtitle, displayName }: PortalLayoutProps) {
  const pathname = usePathname()
  const router = useRouter()
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)
  const { role: currentRole, isLoading, isAuthenticated, logout } = useAuth()
  const [isCheckingAuth, setIsCheckingAuth] = useState(true)

  useEffect(() => {
    if (!isLoading) {
      if (!isAuthenticated || !currentRole) {
        router.push(ROLE_LOGIN[role])
      } else if (currentRole !== role) {
        // Signed in, but for another portal: go to that portal instead of a login page
        router.push(ROLE_HOME[currentRole])
      } else {
        setIsCheckingAuth(false)
      }
    }
  }, [isLoading, isAuthenticated, currentRole, role, router])

  const handleLogout = async () => {
    await logout()
    router.push(ROLE_LOGIN[role])
  }

  const getBreadcrumbs = () => {
    const paths = pathname.split("/").filter(Boolean)
    const breadcrumbs: { label: string; href: string }[] = []

    let currentPath = ""
    paths.forEach((path) => {
      currentPath += `/${path}`
      const navItem = navItems.find(item => item.href === currentPath)
      breadcrumbs.push({
        label: navItem?.label || path.charAt(0).toUpperCase() + path.slice(1),
        href: currentPath
      })
    })

    return breadcrumbs
  }

  const isActive = (href: string) => pathname === href

  if (isLoading || isCheckingAuth) {
    return (
      <div className="min-h-screen bg-gradient-to-br from-slate-900 via-blue-900 to-slate-900 flex items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-blue-500" />
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-900 via-blue-900 to-slate-900">
      {/* Header */}
      <header className="print:hidden sticky top-0 z-50 border-b border-blue-500/20 bg-slate-900/90 backdrop-blur-xl shadow-2xl transition-all duration-300">
        <div className="container mx-auto px-4 py-4">
          <div className="flex items-center justify-between gap-4">
            {/* Logo */}
            <Link
              href={homeHref}
              className="flex items-center gap-2 text-xl font-bold text-white hover:text-blue-400 transition-colors group"
            >
              <div className="p-2 rounded-lg bg-gradient-to-br from-blue-500 to-cyan-500 group-hover:shadow-lg group-hover:shadow-blue-500/50 transition-all duration-300">
                <Calendar className="w-5 h-5 text-white group-hover:scale-110 transition-transform" />
              </div>
              <div className="hidden sm:block min-w-0">
                <span className="block whitespace-nowrap">Timetable System</span>
                {subtitle && (
                  <span title={subtitle} className="block max-w-56 xl:max-w-48 min-[1700px]:max-w-72 truncate text-xs font-normal text-slate-400">
                    {subtitle}
                  </span>
                )}
              </div>
            </Link>

            {/* Desktop Navigation */}
            <nav className="hidden xl:flex items-center gap-0.5 [&_a>button]:px-2 2xl:[&_a>button]:px-2.5">
              {navItems.filter((item) => !item.menuOnly).map((item) => {
                const Icon = item.icon
                const active = isActive(item.href)
                return (
                  <Link key={item.href} href={item.href}>
                    <Button
                      variant={active ? "default" : "ghost"}
                      size="sm"
                      className={
                        item.highlight && !active
                          ? "bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-400 hover:text-emerald-300 border border-emerald-500/20 transition-all duration-200"
                          : active
                          ? "bg-blue-500 text-white shadow-lg shadow-blue-500/30"
                          : "text-slate-300 hover:text-white hover:bg-blue-500/10 transition-all duration-200"
                      }
                    >
                      <Icon className="w-4 h-4 hidden 2xl:inline" />
                      {item.label}
                    </Button>
                  </Link>
                )
              })}
              <div className="ml-2 pl-2 border-l border-blue-500/20 flex items-center gap-1 2xl:gap-2">
                <span title={displayName ?? undefined} className="text-sm text-slate-400 hidden min-[1700px]:inline max-w-40 truncate whitespace-nowrap">
                  {displayName}
                </span>
                <PasswordDialog />
                <ClickSpark sparkColor="#ef4444" className="relative inline-block shrink-0">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={handleLogout}
                    className="text-red-400 hover:text-red-300 hover:bg-red-500/10"
                  >
                    <LogOut className="w-4 h-4 hidden xl:inline" />
                    Logout
                  </Button>
                </ClickSpark>
              </div>
            </nav>

            {/* Mobile Menu Button */}
            <Button
              variant="ghost"
              size="sm"
              aria-label={mobileMenuOpen ? "Close menu" : "Open menu"}
              className="xl:hidden text-white hover:text-blue-400 hover:bg-blue-500/10"
              onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
            >
              {mobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
            </Button>
          </div>
        </div>

        {/* Mobile Navigation */}
        {mobileMenuOpen && (
          <div className="xl:hidden border-t border-blue-500/20 bg-slate-900/95 backdrop-blur-xl animate-in slide-in-from-top-4 duration-300">
            <div className="container mx-auto px-4 py-4 space-y-2">
              <div className="pb-2 mb-2 border-b border-blue-500/20">
                <p className="text-sm font-medium text-white">{displayName}</p>
                {subtitle && (
                  <p className="text-xs text-slate-400">{subtitle}</p>
                )}
              </div>
              {navItems.map((item) => {
                const Icon = item.icon
                const active = isActive(item.href)
                return (
                  <Link key={item.href} href={item.href} onClick={() => setMobileMenuOpen(false)}>
                    <Button
                      variant={active ? "default" : "ghost"}
                      size="sm"
                      className={
                        item.highlight && !active
                          ? "w-full justify-start bg-emerald-500/10 text-emerald-400 border border-emerald-500/20"
                          : active
                          ? "w-full justify-start bg-blue-500 text-white"
                          : "w-full justify-start text-slate-300 hover:text-white hover:bg-blue-500/10"
                      }
                    >
                      <Icon className="w-4 h-4 mr-2" />
                      {item.label}
                    </Button>
                  </Link>
                )
              })}
              <PasswordDialog label="Change password" className="w-full justify-start text-slate-300 hover:text-white hover:bg-blue-500/10" />
              <Button
                variant="ghost"
                size="sm"
                onClick={handleLogout}
                className="w-full justify-start text-red-400 hover:text-red-300 hover:bg-red-500/10"
              >
                <LogOut className="w-4 h-4 mr-2" />
                Logout
              </Button>
            </div>
          </div>
        )}
      </header>

      {/* Breadcrumbs */}
      {pathname !== homeHref && (
        <div className="print:hidden border-b border-blue-500/20 bg-slate-900/50 backdrop-blur">
          <div className="container mx-auto px-4 py-3">
            <nav className="flex items-center gap-2 text-sm text-slate-400">
              {getBreadcrumbs().map((crumb, index) => (
                <div key={crumb.href} className="flex items-center gap-2">
                  {index > 0 && <ChevronRight className="w-4 h-4" />}
                  <Link
                    href={crumb.href}
                    className={
                      index === getBreadcrumbs().length - 1
                        ? "text-white font-medium"
                        : "hover:text-white transition-colors"
                    }
                  >
                    {crumb.label}
                  </Link>
                </div>
              ))}
            </nav>
          </div>
        </div>
      )}

      {/* Main Content */}
      {/* No entrance animation here: it leaves a transform, which breaks position: fixed inside */}
      <main className="container mx-auto px-4 py-8">
        {children}
      </main>

      {/* Footer */}
      <footer className="print:hidden border-t border-blue-500/20 bg-slate-900/50 backdrop-blur mt-auto">
        <div className="container mx-auto px-4 py-6 text-center text-sm text-slate-400">
          <p>Timetable Scheduling System - ILP & GA Optimization</p>
        </div>
      </footer>
    </div>
  )
}

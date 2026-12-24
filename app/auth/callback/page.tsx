"use client"

import { useEffect, Suspense } from "react"
import { useRouter, useSearchParams } from "next/navigation"
import { useAuth } from "@/lib/auth-context-integrated"
import { announceCookieSession } from "@/lib/authenticated-fetch"
import { AGENTS_HOME_PATH } from "@/lib/agents-home-path"
import { ThinkingIndicator } from "@/components/ui/thinking-indicator"
function AuthCallbackContent() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const { hydrateSession, sessionStatus, token: bearer } = useAuth()

  useEffect(() => {

    const handleCallback = async () => {
      const token = searchParams.get('token')
      const sso = searchParams.get('sso')
      const error = searchParams.get('error')

      if (error) {
        router.push('/auth/login?error=' + encodeURIComponent('Error de autenticación'))
        return
      }

      if (token) {
        // Session JWTs must never cross the OAuth redirect URL. Successful
        // providers set the HttpOnly cookie server-side and use sso=success.
        router.replace('/auth/login?error=' + encodeURIComponent('Enlace de autenticación no válido'))
        return
      } else if (sso === 'success') {
        // Successful hydration mounts a fresh account workspace. Reaching
        // the callback in that workspace must not start another SSO check.
        if (sessionStatus === 'authenticated' && !bearer) {
          router.replace(AGENTS_HOME_PATH)
          return
        }
        const hydration = await hydrateSession()
        if (hydration.status === 'authenticated') {
          announceCookieSession("recheck")
          router.replace(AGENTS_HOME_PATH)
        } else if (hydration.status === 'unauthenticated') {
          router.replace('/auth/login?error=' + encodeURIComponent('La sesión es inválida o expiró'))
        } else {
          router.replace('/auth/login?error=' + encodeURIComponent('Error de autenticación'))
        }
      } else {
        router.push('/auth/login')
      }
    }

    handleCallback()
    // Auth methods come from useAuth() and are intentionally NOT in
    // deps — the callback fires exactly once per searchParams/router
    // change (i.e. once per auth-callback navigation). Re-firing on
    // a context function identity change would re-run the redirect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams, router])

  return (
    <div className="min-h-screen flex items-center justify-center">
      <div className="text-center">
        <ThinkingIndicator size="lg" className="mx-auto mb-4" />
        <p>Completando autenticación…</p>
      </div>
    </div>
  )
}


export default function AuthCallback() {
  return (
    <Suspense fallback={
      <div className="min-h-screen flex items-center justify-center">
        <div className="text-center">
          <ThinkingIndicator size="lg" className="mx-auto mb-4" />
          <p>Cargando…</p>
        </div>
      </div>
    }>
      <AuthCallbackContent />
    </Suspense>
  )
}
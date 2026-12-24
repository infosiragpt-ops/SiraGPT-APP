"use client"

import type React from "react"
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react"
import { apiClient } from "./api"
import {
  announceCookieSession,
  clearAuthenticatedFetchCsrfCache,
  COOKIE_SESSION_NOTICE,
  invalidateAuthSession,
  isSessionStorageEvent,
} from "./authenticated-fetch"
import { clearAllChatDrafts } from "@/hooks/use-chat-draft"
import { clearPersistedComposerQueues } from "@/lib/chat/composer-queue"
import { clearComposerSessions } from "@/lib/chat/composer-session"

interface User {
  id: string
  name: string
  email: string
  avatar?: string
  plan: string
  isAdmin: boolean
  isSuperAdmin?: boolean
  apiUsage: number
  monthlyLimit: number
  createdAt: string
  updatedAt: string
}

export type AuthSessionStatus = "loading" | "authenticated" | "unauthenticated" | "error"

export type SessionHydrationResult =
  | { status: "authenticated"; user: User }
  | { status: "unauthenticated" }
  | { status: "error"; error: unknown }
  | { status: "cancelled" }

interface AuthContextType {
  user: User | null
  login: (email: string, password: string) => Promise<boolean>
  register: (name: string, email: string, password: string) => Promise<boolean>
  logout: () => void
  isLoading: boolean
  isAuthenticated: boolean
  sessionStatus: AuthSessionStatus
  token: string | null
  loginWithToken: (token: string) => Promise<boolean>
  hydrateSession: () => Promise<SessionHydrationResult>
  /**
   * Patch the current user locally. Useful for UI-only updates (e.g. a local fallback when
   * backend subscription endpoint is not yet implemented).
   */
  refreshUser: () => Promise<void>
}

const AuthContext = createContext<AuthContextType | undefined>(undefined)
const AUTH_CHECK_TIMEOUT_MS = 12000

function normalizeLoginPassword(password: string): string {
  return String(password || "")
    .replace(/[\u200B-\u200D\uFEFF\u2028\u2029\r\n\t]/g, "")
    .trim()
}

function withAuthTimeout<T>(promise: Promise<T>, message: string): Promise<T> {
  let timeoutId: number | undefined
  const timeout = new Promise<never>((_, reject) => {
    timeoutId = window.setTimeout(() => reject(new Error(message)), AUTH_CHECK_TIMEOUT_MS)
  })

  return Promise.race([promise, timeout]).finally(() => {
    if (timeoutId) window.clearTimeout(timeoutId)
  })
}

function isUnauthorizedAuthError(error: unknown): boolean {
  const status = Number((error as { status?: unknown; statusCode?: unknown } | null)?.status
    ?? (error as { statusCode?: unknown } | null)?.statusCode)
  return status === 401
}

export function AuthProvider({ children }: { children: React.ReactNode }) {

  const [user, setUser] = useState<User | null>(null)
  const [token, setToken] = useState<string | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [sessionStatus, setSessionStatus] = useState<AuthSessionStatus>("loading")
  const authEpochRef = useRef(0)
  const mountedRef = useRef(false)
  const sessionHydrationRef = useRef<Promise<SessionHydrationResult> | null>(null)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      authEpochRef.current += 1
      sessionHydrationRef.current = null
    }
  }, [])

  // The API client dispatches this once when a token refresh definitively
  // fails (see ApiClient._tryRefresh): the tab goes to «unauthenticated» so
  // pollers stop hammering /auth/refresh and the user sees the login.
  useEffect(() => {
    if (typeof window === 'undefined') return undefined
    const onExpired = () => {
      authEpochRef.current += 1
      sessionHydrationRef.current = null
      setIsLoading(false)
      clearComposerSessions()
      apiClient.setToken(null)
      setToken(null)
      setUser(null)
      setSessionStatus("unauthenticated")
    }
    window.addEventListener('siragpt:session-expired', onExpired)
    return () => window.removeEventListener('siragpt:session-expired', onExpired)
  }, [])

  // Storage already changed the transport's bearer. Do not keep the
  // previous user's components alive while /auth/me identifies its owner,
  // and never write an event payload back to storage from this tab.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (!isSessionStorageEvent(event)) return
      const epoch = ++authEpochRef.current
      const current = () => mountedRef.current && epoch === authEpochRef.current
      sessionHydrationRef.current = null
      clearAuthenticatedFetchCsrfCache()
      setUser(null)
      setToken(null)
      let saved: string | null = null
      try { saved = localStorage.getItem('auth-token') } catch { /* cookie-only */ }
      const loggedOut = !saved && (event.key === null || event.key === "auth-token" ||
        (event.key === COOKIE_SESSION_NOTICE && event.newValue?.startsWith("logout:")))
      if (loggedOut) {
        clearComposerSessions()
        setSessionStatus("unauthenticated")
        setIsLoading(false)
        return
      }
      setIsLoading(true)
      setSessionStatus("loading")
      void withAuthTimeout(apiClient.getCurrentUser(), "Session check timed out")
        .then(response => {
          if (!current()) return
          if (!response?.user?.id) throw new Error("Missing session identity")
          setUser(response.user)
          setToken(saved)
          setSessionStatus("authenticated")
        })
        .catch(error => {
          if (current()) setSessionStatus(isUnauthorizedAuthError(error) ? "unauthenticated" : "error")
        })
        .finally(() => { if (current()) setIsLoading(false) })
    }
    window.addEventListener("storage", onStorage)
    return () => window.removeEventListener("storage", onStorage)
  }, [])

  const hydrateSession = useCallback(async (): Promise<SessionHydrationResult> => {
    if (sessionHydrationRef.current) return sessionHydrationRef.current

    const hydrationEpoch = ++authEpochRef.current
    const isCurrentHydration = () => (
      mountedRef.current && authEpochRef.current === hydrationEpoch
    )

    // SAML establishes an httpOnly cookie session. Explicitly clear any stale
    // bearer snapshot so /auth/me is authenticated only by that cookie.
    apiClient.setToken(null)
    setToken(null)
    setIsLoading(true)
    setSessionStatus("loading")

    const hydration = (async (): Promise<SessionHydrationResult> => {
      try {
        const response = await withAuthTimeout(
          apiClient.getCurrentUser(),
          "Cookie session check timed out",
        )
        if (!response?.user) {
          throw new Error("Invalid cookie session response")
        }
        if (!isCurrentHydration()) return { status: "cancelled" }

        setUser(response.user)
        setSessionStatus("authenticated")
        return { status: "authenticated", user: response.user }
      } catch (error) {
        if (!isCurrentHydration()) return { status: "cancelled" }

        setUser(null)

      // OLA200_WAVE_F FE-064 — drop CSRF cache + refresh family so the next login cannot reuse them.
      try { clearAuthenticatedFetchCsrfCache() } catch { /* ignore */ }
      try {
        window.localStorage.removeItem("siragpt:refresh-family")
        window.localStorage.removeItem("siragpt:refresh-version")
      } catch { /* ignore */ }

        if (isUnauthorizedAuthError(error)) {
          setSessionStatus("unauthenticated")
          return { status: "unauthenticated" }
        }

        console.error("Cookie session hydration failed:", error)
        setSessionStatus("error")
        return { status: "error", error }
      } finally {
        if (isCurrentHydration()) setIsLoading(false)
      }
    })()

    sessionHydrationRef.current = hydration
    void hydration.finally(() => {
      if (sessionHydrationRef.current === hydration) {
        sessionHydrationRef.current = null
      }
    })
    return hydration
  }, [])

  useEffect(() => {
    let cancelled = false

    const checkAuth = async () => {
      let savedToken: string | null = null
      try { savedToken = localStorage.getItem('auth-token') } catch { /* cookie-only */ }
      if (!savedToken) {
        await hydrateSession()
        return
      }

      const checkEpoch = authEpochRef.current
      const isCurrentCheck = () => !cancelled && authEpochRef.current === checkEpoch
      try {
        if (!isCurrentCheck()) return
        setToken(savedToken)
        apiClient.setToken(savedToken)

        const response = await withAuthTimeout(
          apiClient.getCurrentUser(),
          'Auth check timed out'
        )
        if (isCurrentCheck()) {
          setUser(response.user)
          setSessionStatus("authenticated")
        }
      } catch (error) {
        if (!isCurrentCheck()) return
        apiClient.setToken(null)
        setToken(null)
        setUser(null)
        if (isUnauthorizedAuthError(error)) {
          setSessionStatus("unauthenticated")
        } else {
          console.error('Auth check failed:', error)
          setSessionStatus("error")
        }
      } finally {
        if (isCurrentCheck()) setIsLoading(false)
      }
    }

    checkAuth()

    return () => {
      cancelled = true
    }
  }, [hydrateSession])

  const login = async (email: string, password: string): Promise<boolean> => {
    const loginEpoch = ++authEpochRef.current
    setIsLoading(true)
    setSessionStatus("loading")
    try {
      const response = await apiClient.login({
        email: email.trim(),
        password: normalizeLoginPassword(password),
      })
      if (!response?.user || !response?.token) {
        throw new Error('Invalid login response')
      }
      if (authEpochRef.current !== loginEpoch) return false
      apiClient.setToken(response.token)
      setUser(response.user)
      setToken(response.token)
      setSessionStatus("authenticated")
      return true
    } catch (error) {
      console.error('Login failed:', error)
      if (authEpochRef.current === loginEpoch) {
        setSessionStatus(isUnauthorizedAuthError(error) ? "unauthenticated" : "error")
      }
      return false
    } finally {
      if (authEpochRef.current === loginEpoch) setIsLoading(false)
    }
  }

  const register = async (name: string, email: string, password: string): Promise<boolean> => {
    const registerEpoch = ++authEpochRef.current
    setIsLoading(true)
    setSessionStatus("loading")
    try {
      const response = await apiClient.register({ name, email, password })
      if (authEpochRef.current !== registerEpoch) return false
      setUser(response.user)
      setToken(response.token)
      setSessionStatus("authenticated")
      return true
    } catch (error) {
      console.error('Registration failed:', error)
      if (authEpochRef.current === registerEpoch) setSessionStatus("error")
      // A 4xx is the user's own input (validation, email already registered):
      // rethrow so the page can show the server's field details inline.
      const status = Number((error as { status?: number } | null)?.status)
      if (status >= 400 && status < 500 && status !== 429) throw error
      return false
    } finally {
      if (authEpochRef.current === registerEpoch) setIsLoading(false)
    }
  }

  const loginWithToken = async (token: string): Promise<boolean> => {
    if (!token) return false;

    const tokenLoginEpoch = ++authEpochRef.current
    setIsLoading(true);
    setSessionStatus("loading");
    try {
      apiClient.setToken(token);
      setToken(token);
      setUser(null);

      const response = await apiClient.getCurrentUser();

      if (authEpochRef.current !== tokenLoginEpoch) return false;

      // Step 3: User ki state ko update karein
      setUser(response.user);
      setSessionStatus("authenticated");
      return true;

    } catch (error) {
      if (authEpochRef.current !== tokenLoginEpoch) return false;
      console.error('Login with token failed:', error);
      apiClient.setToken(null);
      setToken(null);
      setUser(null);
      setSessionStatus(isUnauthorizedAuthError(error) ? "unauthenticated" : "error");
      return false;
    } finally {
      if (authEpochRef.current === tokenLoginEpoch) setIsLoading(false);
    }
  };

  const logout = async () => {
    const logoutEpoch = ++authEpochRef.current
    sessionHydrationRef.current = null
    clearComposerSessions()
    setUser(null)
    setToken(null)
    setSessionStatus("unauthenticated")
    setIsLoading(false)
    try {
      await apiClient.logout()
    } catch (error) {
      console.error('Logout error:', error)
    } finally {
      if (authEpochRef.current === logoutEpoch) {
        apiClient.setToken(null)
        if (!token) announceCookieSession("logout")
        clearAllChatDrafts()
        clearPersistedComposerQueues()
      }
    }
  }

  const ownerId = user?.id
  const activeRefresh = useRef<{ run: () => Promise<void>; started: number; confirmed: number } | null>(null)
  const refreshUser = useCallback(async function refresh() {
    const view = activeRefresh.current
    if (!ownerId || view?.run !== refresh) return
    const epoch = authEpochRef.current
    const request = ++view.started
    const current = () => mountedRef.current && epoch === authEpochRef.current &&
      activeRefresh.current === view && request > view.confirmed

    try {
      const latestUser = await apiClient.getCurrentUser()
      const id = latestUser?.user?.id
      // getCurrentUser also supports numeric IDs. Keep the comparison strict.
      const validId = typeof id === 'string' ? id.length > 0 && id.trim() === id : Number.isSafeInteger(id) && id > 0
      if (!current() || !validId) return
      // A newer request still in flight is not proof of ownership. A newer
      // confirmation supersedes older responses, including stale 401s.
      view.confirmed = request
      if (id !== ownerId) {
        // A cookie-only switch may be visible here before any storage event.
        // Retire pending profile reads and prepared writes before rendering it.
        activeRefresh.current = null
        authEpochRef.current += 1
        invalidateAuthSession()
      }
      setUser(latestUser.user)
    } catch (error) {
      if (!current()) return
      console.error("Failed to refresh user:", error)
      if (isUnauthorizedAuthError(error)) {
        authEpochRef.current += 1
        apiClient.setToken(null)
        setToken(null)
        setUser(null)
        setSessionStatus("unauthenticated")
      }
    }
  }, [ownerId])

  // An action can retain its refresh callback across an await. Bind it
  // to this visit, including when the user leaves A and later returns.
  useLayoutEffect(() => {
    activeRefresh.current = { run: refreshUser, started: 0, confirmed: 0 }
    return () => { activeRefresh.current = null }
  }, [refreshUser])

  return (
    <AuthContext.Provider value={{
      user,
      login,
      register,
      logout,
      isLoading,
      isAuthenticated: sessionStatus === "authenticated" && user !== null,
      sessionStatus,
      token,
      loginWithToken,
      hydrateSession,
      refreshUser,
    }}>
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth() {
  const context = useContext(AuthContext)
  if (context === undefined) {
    throw new Error("useAuth must be used within an AuthProvider")
  }
  return context
}

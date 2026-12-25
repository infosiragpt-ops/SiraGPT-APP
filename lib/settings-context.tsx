"use client"

/**
 * settings-context.tsx — single source of truth for all per-user
 * preferences that live in `/settings`. Persists to the backend via
 * GET/PUT /api/users/settings with a 500ms debounced auto-save, and
 * applies the live-preview surface (theme, accent, fontSize, density,
 * reducedMotion, highContrast) onto documentElement as CSS variables
 * + class names so any part of the app re-styles without a reload.
 *
 * Falls back gracefully when the user is anonymous / offline: local
 * state + localStorage keep the UI responsive even when persistence
 * is unavailable, so settings are never blocked by the network.
 */

import React from "react"
import { authenticatedFetch, authSessionGeneration, authSessionSignal } from "./authenticated-fetch"
import { useAuth } from "./auth-context-integrated"
import { restrictAutomaticMemory } from "./chat/automatic-memory"

const API_BASE = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000/api"
const STORAGE_KEY = "siraGPT-settings"

export type ThemeChoice = "light" | "dark" | "system"
export type Density = "compact" | "comfortable" | "spacious"
export type FontSize = "small" | "medium" | "large"
export type AccentColor = "default" | "blue" | "green" | "purple" | "orange" | "red"

export type SettingsShape = {
  // GENERAL — display
  theme: ThemeChoice
  accent: AccentColor
  fontSize: FontSize
  density: Density

  // GENERAL — language & region
  interfaceLanguage: string
  spokenLanguage: string
  /** Corrects what the person types in the message box. */
  autocorrect: boolean
  dateFormat: string
  timeZone: string
  timeFormat: "12h" | "24h"

  // GENERAL — voice & audio
  assistantVoice: string
  autoPlayReplies: boolean
  standaloneVoiceMode: boolean

  // GENERAL — AI models
  defaultModel: string | null
  showAdditionalModels: boolean
  streamResponses: boolean
  // GENERAL — response speed/depth preference (persisted; mirrors Claude's
  // "Velocidad"). thorough = más reflexiva · normal · fast = más directa.
  responseSpeed: "thorough" | "normal" | "fast"

  // GENERAL — accessibility
  keyboardShortcuts: boolean
  reducedMotion: boolean
  highContrast: boolean

  // MODELOS AI
  favoriteModels: string[]

  // PERSONALIZATION
  baseStyle: "default" | "formal" | "casual" | "technical" | "academic"
  locale: string | null
  preferredTone: string | null
  customInstructions: string | null
  profile: { nickname: string; occupation: string; about: string }
  capabilities: {
    memories: boolean
    voiceHistory: boolean
    webSearch: boolean
    codeInterpreter: boolean
    canvas: boolean
    voice: boolean
    advancedVoice: boolean
    connectorSearch: boolean
  }

  // NOTIFICATIONS
  notifications: {
    channels: {
      replies: "off" | "push"
      tasks: "off" | "push" | "email" | "both"
      projects: "off" | "email"
      recommendations: "off" | "push" | "email" | "both"
    }
    inApp: { toasts: boolean; sound: boolean; desktop: boolean }
    quietHoursStart: string
    quietHoursEnd: string
  }

  // APPS — connection state is stored per-app; UI reads `gmailTokens` etc.
  // from the user object too, so this is a thin mirror.
  apps: Record<string, { connected: boolean }>

  // SECURITY
  security: { mfaApp: boolean; mfaPush: boolean }

  // DATA CONTROLS
  dataControls: {
    shareUsage: boolean
    analytics: boolean
    remoteBrowserData: boolean
    saveChatHistory: boolean
  }

  // ACCOUNT — GPT builder profile
  builderProfile: { name: string; website: string; linkedin: string; github: string; email: string }
}

export const DEFAULT_SETTINGS: SettingsShape = {
  theme: "system",
  accent: "default",
  fontSize: "medium",
  density: "comfortable",
  interfaceLanguage: "es",
  spokenLanguage: "auto",
  autocorrect: true,
  dateFormat: "DD/MM/YYYY",
  timeZone: typeof Intl !== "undefined" ? Intl.DateTimeFormat().resolvedOptions().timeZone : "UTC",
  timeFormat: "24h",
  assistantVoice: "cove",
  autoPlayReplies: false,
  standaloneVoiceMode: false,
  defaultModel: null,
  showAdditionalModels: true,
  streamResponses: true,
  responseSpeed: "normal",
  keyboardShortcuts: true,
  reducedMotion: false,
  highContrast: false,
  favoriteModels: [],
  baseStyle: "default",
  locale: null,
  preferredTone: null,
  customInstructions: null,
  profile: { nickname: "", occupation: "", about: "" },
  capabilities: {
    memories: true,
    voiceHistory: false,
    webSearch: true,
    codeInterpreter: true,
    canvas: true,
    voice: true,
    advancedVoice: false,
    connectorSearch: true,
  },
  notifications: {
    channels: { replies: "push", tasks: "both", projects: "email", recommendations: "off" },
    inApp: { toasts: true, sound: false, desktop: false },
    quietHoursStart: "22:00",
    quietHoursEnd: "08:00",
  },
  apps: {},
  security: { mfaApp: false, mfaPush: false },
  dataControls: {
    shareUsage: true,
    analytics: true,
    remoteBrowserData: false,
    saveChatHistory: true,
  },
  builderProfile: { name: "", website: "", linkedin: "", github: "", email: "" },
}

const FONT_SIZE_PX: Record<FontSize, string> = {
  small: "14px",
  medium: "16px",
  large: "18px",
}

const DENSITY_SCALE: Record<Density, string> = {
  compact: "0.85",
  comfortable: "1",
  spacious: "1.15",
}

function applyPreviewVars(s: SettingsShape) {
  if (typeof document === "undefined") return
  const root = document.documentElement

  // Theme — owned exclusively by next-themes (the `dark`/`light` class) +
  // the `.midnight` flag class, the same system the header ThemeToggle and
  // the settings Theme picker drive. We deliberately do NOT touch the theme
  // class here: doing so previously fought next-themes (e.g. a toggle change
  // left `light` and `dark` both applied), so settings.theme is now just a
  // persisted mirror and next-themes is the single source of truth.

  // Accent — the interface is monochrome: --primary comes from the light /
  // dark tokens in globals.css. An inline value here used to beat the
  // `.dark` class and paint near-black buttons on the black canvas, so any
  // stored accent is ignored and a stale inline override is cleared.
  root.style.removeProperty("--primary")
  root.style.removeProperty("--primary-foreground")

  // Font size — base html font-size, everything else scales via rem.
  root.style.fontSize = FONT_SIZE_PX[s.fontSize]

  // Density — custom var we can multiply against spacing utilities.
  root.style.setProperty("--density-scale", DENSITY_SCALE[s.density])

  // Accessibility toggles as classes so CSS can key off them.
  root.classList.toggle("reduce-motion", !!s.reducedMotion)
  root.classList.toggle("high-contrast", !!s.highContrast)
}

type Ctx = {
  settings: SettingsShape
  automaticMemory: boolean
  loaded: boolean
  saveStatus: 'idle' | 'saving' | 'saved' | 'error' | 'conflict'
  savedAt: number | null
  update: (patch: Partial<SettingsShape> | ((prev: SettingsShape) => Partial<SettingsShape>)) => void
  reset: () => void
}

const SettingsContext = React.createContext<Ctx | null>(null)

export function useSettings(): Ctx {
  const ctx = React.useContext(SettingsContext)
  if (!ctx) throw new Error("useSettings must be used within <SettingsProvider>")
  return ctx
}

// Older builds wrote private profile fields into one shared key. A legacy
// entry has no provable owner, so only carry over device accessibility.
function displaySettings(value: Partial<SettingsShape> | null): Partial<SettingsShape> {
  const result: Partial<SettingsShape> = {}
  if (value?.fontSize && Object.hasOwn(FONT_SIZE_PX, value.fontSize)) result.fontSize = value.fontSize
  if (value?.density && Object.hasOwn(DENSITY_SCALE, value.density)) result.density = value.density
  if (typeof value?.reducedMotion === "boolean") result.reducedMotion = value.reducedMotion
  if (typeof value?.highContrast === "boolean") result.highContrast = value.highContrast
  return result
}

function readSettings(key: string): Partial<SettingsShape> {
  try {
    const value = JSON.parse(localStorage.getItem(key) || "null")
    return value && typeof value === "object" && !Array.isArray(value) ? value : {}
  } catch { return {} }
}

// An opt-out takes effect before the settings debounce. Local storage has
// no atomic compare-and-delete, so a receipt retires only its own revision.
// A pointer without a matching receipt can only veto, never enable memory.
const receiptKey = (key: string, revision: string) => key + ":confirmed:" + revision

function readVeto(key: string): string | null {
  try {
    const id = localStorage.getItem(key)
    return id && localStorage.getItem(receiptKey(key, id)) !== "1" ? id : null
  } catch { return null }
}

function rememberVeto(key: string) {
  const id = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`
  try {
    const previous = localStorage.getItem(key)
    localStorage.setItem(key, id)
    if (previous) localStorage.removeItem(receiptKey(key, previous))
  } catch { /* restricted storage: this mount only */ }
  return id
}

function releaseVeto(key: string, id: string) {
  try {
    if (localStorage.getItem(key) === id) {
      const receipt = receiptKey(key, id)
      localStorage.setItem(receipt, "1")
      if (localStorage.getItem(key) !== id) localStorage.removeItem(receipt)
    }
  } catch { /* a later visit must verify again */ }
  return readVeto(key)
}

function withoutMemory(settings: SettingsShape): SettingsShape {
  return { ...settings, capabilities: { ...settings.capabilities, memories: false } }
}

// Retire private views even when a new login confirms the same account.
// Preferences remain per account. Refreshing a profile or rotating its
// bearer in the same session preserves active streams and editor state.
export function SettingsProvider({ children }: { children: React.ReactNode }) {
  const { user, sessionStatus } = useAuth()
  const owner = sessionStatus === "authenticated" && user?.id != null ? String(user.id) : ""
  const storageKey = owner ? STORAGE_KEY + ":account:" + encodeURIComponent(owner) : STORAGE_KEY
  const viewKey = owner ? storageKey + ":" + authSessionGeneration() : storageKey
  return (
    <AccountSettings key={viewKey} storageKey={storageKey} owner={owner}>
      {children}
    </AccountSettings>
  )
}

function AccountSettings({ children, storageKey, owner }: {
  children: React.ReactNode
  storageKey: string
  owner: string
}) {
  const vetoKey = storageKey + ":memory-off"
  const [restoredVeto] = React.useState(() => owner ? readVeto(vetoKey) : null)
  const veto = React.useRef(restoredVeto)
  const [peerVeto, setPeerVeto] = React.useState(false)
  // localStorage is read synchronously in the state initializer (the
  // provider tree is client-only, ssr:false) so the first render already
  // carries the user's font size / accessibility choices.
  const [settings, setSettings] = React.useState<SettingsShape>(() => {
    const defaults = mergeDeep(DEFAULT_SETTINGS, displaySettings(readSettings(STORAGE_KEY)))
    const preferences = owner ? mergeDeep(defaults, readSettings(storageKey)) : defaults
    return restoredVeto ? withoutMemory(preferences) : preferences
  })
  const [loaded, setLoaded] = React.useState(false)
  const [confirmedMemory, setConfirmedMemory] = React.useState<boolean | null>(null)
  const initialMemory = React.useRef(settings.capabilities?.memories)
  const pendingMemory = React.useRef<boolean | null>(restoredVeto ? false : null)
  const visibleMemory = peerVeto ? false : settings.capabilities?.memories
  const automaticMemory = visibleMemory === true && confirmedMemory === true
    && pendingMemory.current === null && !veto.current
  const session = authSessionSignal()
  React.useLayoutEffect(() => {
    if (owner && !automaticMemory) return restrictAutomaticMemory(session)
  }, [owner, automaticMemory, session])
  const [saveStatus, setSaveStatus] = React.useState<Ctx['saveStatus']>('idle')
  const [savedAt, setSavedAt] = React.useState<number | null>(null)
  const debounceRef = React.useRef<ReturnType<typeof setTimeout> | null>(null)
  const edited = React.useRef(false)
  const editVersion = React.useRef(0)

  const { sessionStatus } = useAuth()

  // A change of account can unmount this provider during the debounce.
  // Record only an actual transition to off, never a server default.
  const previousMemory = React.useRef(visibleMemory)
  React.useLayoutEffect(() => {
    const wasEnabled = previousMemory.current
    previousMemory.current = visibleMemory
    if (owner && !peerVeto && !session.aborted && edited.current && wasEnabled && visibleMemory === false
        && (confirmedMemory !== false || pendingMemory.current === true)) {
      veto.current = rememberVeto(vetoKey)
    }
  }, [visibleMemory, owner, peerVeto, session, confirmedMemory, vetoKey])

  React.useLayoutEffect(() => {
    if (!owner) return
    const onStorage = (event: StorageEvent) => {
      if (session.aborted || event.key !== vetoKey || !event.newValue) return
      try {
        if (event.storageArea !== localStorage || localStorage.getItem(vetoKey) !== event.newValue) return
      } catch { return }
      // Changing settings here would schedule another PUT if this tab has
      // unsaved display edits. Overlay the veto until a local decision.
      veto.current = event.newValue
      pendingMemory.current = false
      setPeerVeto(true)
      setSaveStatus("conflict")
    }
    window.addEventListener("storage", onStorage)
    return () => window.removeEventListener("storage", onStorage)
  }, [owner, session, vetoKey])

  // Hydrate: localStorage is already applied by the state initializer
  // above; the backend (authoritative) follows once there is a session.
  // Anonymous visitors used to hit GET /users/settings → 401 on every page
  // load (prod 2026-09-27).
  React.useEffect(() => {
    if (sessionStatus === "loading") return
    if (sessionStatus !== "authenticated" || !owner) {
      setLoaded(true)
      return
    }
    let cancelled = false
    const controller = new AbortController()
    const requestedVeto = veto.current
    authenticatedFetch(`${API_BASE}/users/settings`, {
      signal: controller.signal, cache: "no-store",
      headers: { "X-Memory-Account": encodeURIComponent(owner) },
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (cancelled || session.aborted || !data || typeof data !== "object" || Array.isArray(data)) return
        const incoming = data.settings ?? {}
        if (typeof incoming !== "object" || Array.isArray(incoming)) return
        const memory = incoming.capabilities?.memories
        const enabled = memory === undefined || memory === true
        setConfirmedMemory(enabled)
        if (!edited.current) {
          if (memory === false && veto.current && veto.current === requestedVeto) {
            veto.current = releaseVeto(vetoKey, veto.current)
            if (!veto.current) pendingMemory.current = null
          }
          const localOnly = Boolean(veto.current)
          setSettings(prev => {
            const next = mergeDeep(prev, incoming)
            return localOnly ? withoutMemory(next) : next
          })
          if (localOnly) setSaveStatus("error")
        } else {
          // An unrelated edit made while loading must not restore the
          // default over a server opt-out. Keep an explicit local change.
          const useMemory = enabled && !veto.current
          setSettings(prev => prev.capabilities?.memories === initialMemory.current
            ? { ...prev, capabilities: { ...prev.capabilities, memories: useMemory } } : prev)
        }
      })
      .catch(() => { /* offline — localStorage state is enough */ })
      .finally(() => { if (!cancelled) setLoaded(true) })
    return () => { cancelled = true; controller.abort() }
  }, [owner, sessionStatus, session, vetoKey])

  // Apply preview vars every time settings change — this is what makes
  // density/fontSize/accessibility classes flip live without a reload.
  // Layout effect so the stored font size and reduce-motion class land
  // before the first paint (no 16px frame followed by a rem reflow).
  React.useLayoutEffect(() => { applyPreviewVars(settings) }, [settings])

  // Debounced persist: bundles rapid toggle chains into one PUT so a
  // user dragging a slider doesn't generate 50 network calls.
  React.useEffect(() => {
    if (!loaded || !edited.current) return
    try { localStorage.setItem(storageKey, JSON.stringify(owner ? settings : displaySettings(settings))) } catch { /* ignore */ }
    if (!owner || sessionStatus !== "authenticated") return
    const controller = new AbortController()
    const version = editVersion.current
    const requestedVeto = veto.current
    const stale = () => controller.signal.aborted || session.aborted || version !== editVersion.current
    setSaveStatus('saving')
    debounceRef.current = setTimeout(() => {
      if (stale()) return
      const capabilities: Partial<SettingsShape["capabilities"]> = { ...settings.capabilities }
      const memory = capabilities.memories
      // Keep an unconfirmed choice local. An unrelated edit must never
      // replay an enable after a conflict or a lost acknowledgement.
      const known = pendingMemory.current ?? (veto.current && memory ? false : confirmedMemory ?? initialMemory.current)
      if (requestedVeto === veto.current && typeof memory === "boolean" && memory !== known) {
        pendingMemory.current = memory
      } else delete capabilities.memories
      authenticatedFetch(`${API_BASE}/users/settings`, {
        signal: controller.signal,
        method: "PUT",
        headers: { "Content-Type": "application/json", "X-Memory-Account": encodeURIComponent(owner) },
        body: JSON.stringify({ ...settings, capabilities }),
      })
        .then(async (r) => {
          if (r.status === 409) {
            if (!stale()) {
              edited.current = false
              setSaveStatus('conflict')
            }
            return
          }
          if (!r.ok) throw new Error(`HTTP ${r.status}`)
          const saved = (await r.json())?.settings?.capabilities?.memories
          if (stale()) return
          if (veto.current !== requestedVeto) {
            edited.current = false
            setSaveStatus("conflict")
            return
          }
          if (pendingMemory.current !== null && saved !== pendingMemory.current) throw new Error("memory_unconfirmed")
          // A display-only save may echo an old server value. Only an
          // explicit enable and its own positive receipt can lift a veto.
          if (veto.current && saved !== false && !(saved === true && capabilities.memories === true)) {
            throw new Error("memory_unconfirmed")
          }
          if (veto.current) {
            veto.current = releaseVeto(vetoKey, veto.current)
            if (veto.current) {
              // Another opt-out superseded this receipt.
              pendingMemory.current = false
              edited.current = false
              setSettings(withoutMemory)
              setSaveStatus("conflict")
              return
            }
          }
          edited.current = false
          pendingMemory.current = null
          if (typeof saved === "boolean") {
            setConfirmedMemory(saved)
            if (saved !== memory) setSettings(prev => ({ ...prev, capabilities: { ...prev.capabilities, memories: saved } }))
          }
          setSaveStatus('saved')
          setSavedAt(Date.now())
        })
        .catch(() => {
          if (stale()) return
          setSaveStatus('error')
          // localStorage keeps the UI in sync so the user doesn't lose
          // their choice; error state just flags it for next retry.
        })
    }, 500)
    return () => {
      controller.abort()
      if (debounceRef.current) clearTimeout(debounceRef.current)
    }
  }, [settings, loaded, owner, sessionStatus, session, storageKey, confirmedMemory, vetoKey])

  const update = React.useCallback<Ctx["update"]>((patch) => {
    editVersion.current++
    edited.current = true
    setPeerVeto(false)
    setSettings((prev) => {
      const visible = peerVeto ? withoutMemory(prev) : prev
      const p = typeof patch === "function" ? patch(visible) : patch
      return mergeDeep(visible, p)
    })
  }, [peerVeto])

  const reset = React.useCallback(() => {
    editVersion.current++
    edited.current = true
    setPeerVeto(false)
    setSettings({ ...DEFAULT_SETTINGS })
  }, [])

  return (
    <SettingsContext.Provider value={{ settings: peerVeto ? withoutMemory(settings) : settings, loaded, saveStatus, savedAt, update, reset, automaticMemory }}>
      {children}
    </SettingsContext.Provider>
  )
}

function mergeDeep<T extends Record<string, any>>(target: T, source: Partial<T> | undefined): T {
  if (!source) return target
  const isObj = (x: any) => x && typeof x === "object" && !Array.isArray(x)
  if (!isObj(target) || !isObj(source)) return (source as T) ?? target
  const out: any = { ...target }
  for (const k of Object.keys(source)) {
    if (k === "__proto__" || k === "prototype" || k === "constructor") continue
    const sv = (source as any)[k]
    const tv = (target as any)[k]
    if (isObj(sv) && isObj(tv)) out[k] = mergeDeep(tv, sv)
    else if (sv !== undefined) out[k] = sv
  }
  return out as T
}

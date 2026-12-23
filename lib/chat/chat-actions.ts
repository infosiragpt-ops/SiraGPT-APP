/**
 * Chat-level actions shared by the /agentes header title menu and the
 * sidebar (claude.ai style: Programar · Convertir en habilidad · Copiar ID ·
 * Fijar · Cambiar nombre · Añadir al proyecto · Archivar · Eliminar).
 *
 * The sidebar owns the folder/archive/schedule state (localStorage +
 * account sync), so the header asks it to act through a window event
 * instead of duplicating that logic. Navigation requests work the same
 * way: the sidebar holds the app router.
 */

import {
  CHAT_FOLDERS_STORAGE_KEY,
  CHAT_FOLDER_NAMES_STORAGE_KEY,
  SUGGESTED_CHAT_FOLDERS,
  listChatFolderNames,
  parseChatFolderAssignments,
  parseChatFolderNameList,
} from "@/lib/sidebar-chat-folders"

export const CHAT_ACTION_EVENT = "sira:chat-action"
export const NAVIGATE_EVENT = "sira:navigate"
export const COMPOSER_PREFILL_EVENT = "sira:composer-prefill"
const COMPOSER_PREFILL_KEY = "sira:composer-prefill:v2"
const COMPOSER_PREFILL_OWNER = "sira:composer-prefill:owner"
const PREFILL_TTL_MS = 5 * 60 * 1000

export type ChatActionKind = "schedule" | "archive" | "folder"

export type ChatActionDetail = {
  action: ChatActionKind
  chatId: string
  title?: string | null
  /** `folder`: destination name, or null to take the chat out of its folder. */
  folder?: string | null
}

/** Ask the sidebar (owner of folders/archive/schedule) to run an action. */
export function requestChatAction(detail: ChatActionDetail): boolean {
  if (typeof window === "undefined" || !detail?.chatId) return false
  window.dispatchEvent(new CustomEvent<ChatActionDetail>(CHAT_ACTION_EVENT, { detail }))
  return true
}

/** SPA navigation without mounting a router in every component. */
export function requestNavigation(href: string): void {
  if (typeof window === "undefined" || !href) return
  const event = new CustomEvent<{ href: string }>(NAVIGATE_EVENT, { detail: { href }, cancelable: true })
  const handled = !window.dispatchEvent(event)
  // No sidebar mounted (public pages): fall back to a full navigation.
  if (!handled) window.location.assign(href)
}

function readJson(key: string): unknown {
  try {
    const raw = window.localStorage.getItem(key)
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

/** Folder names the user can send a chat to, plus the chat's current one. */
export function readChatFolders(chatId?: string | null): { folders: string[]; current: string | null } {
  if (typeof window === "undefined") return { folders: [...SUGGESTED_CHAT_FOLDERS], current: null }
  const assignments = parseChatFolderAssignments(readJson(CHAT_FOLDERS_STORAGE_KEY))
  const named = parseChatFolderNameList(readJson(CHAT_FOLDER_NAMES_STORAGE_KEY))
  const folders = listChatFolderNames(assignments, [...SUGGESTED_CHAT_FOLDERS, ...named])
  return { folders, current: (chatId && assignments[chatId]) || null }
}

type NewChatTarget = { ownerId: string; sourceChatId: string; skill?: "skill-creator" }
type NewChatBrief = { text: string; skill?: "skill-creator" }
export type ComposerPrefill =
  | { kind: "current"; text: string }
  | ({ kind: "new"; text: string; at: number } & NewChatTarget)

export function clearComposerPrefill() {
  if (typeof window === "undefined") return
  // Never restore the old, unowned handoff.
  for (const key of [COMPOSER_PREFILL_OWNER, COMPOSER_PREFILL_KEY, "sira:composer-prefill"]) {
    try { window.sessionStorage.removeItem(key) } catch { /* storage unavailable */ }
  }
}

export function newChatPrefill(value: unknown, ownerId: string | null | undefined): NewChatBrief | null {
  const brief = value as Partial<Extract<ComposerPrefill, { kind: "new" }>> | null
  if (!brief || brief.kind !== "new" || typeof ownerId !== "string" || !ownerId.trim() || ownerId !== brief.ownerId ||
      typeof brief.sourceChatId !== "string" || !brief.sourceChatId.trim() ||
      typeof brief.text !== "string" || !brief.text.trim() ||
      typeof brief.at !== "number" || !Number.isSafeInteger(brief.at) ||
      brief.at > Date.now() || Date.now() - brief.at > PREFILL_TTL_MS) return null
  if (brief.skill !== undefined && brief.skill !== "skill-creator") return null
  return { text: brief.text, skill: brief.skill }
}

/** The fixed «Corregir» prompt is a synchronous action on the current
 * composer. Only an explicitly targeted new chat may cross a navigation. */
export function setComposerPrefill(text: string, target?: NewChatTarget): void {
  if (typeof window === "undefined") return
  const value = String(text || "").trim()
  if (!value) return
  let detail: ComposerPrefill = { kind: "current", text: value }
  if (target) {
    detail = { kind: "new", ownerId: target.ownerId, sourceChatId: target.sourceChatId, skill: target.skill, text: value, at: Date.now() }
    if (!newChatPrefill(detail, target.ownerId)) return
    clearComposerPrefill()
    try {
      window.sessionStorage.setItem(COMPOSER_PREFILL_KEY, JSON.stringify(detail))
      window.sessionStorage.setItem(COMPOSER_PREFILL_OWNER, target.ownerId)
    } catch { /* the mounted composer can still follow the transition */ }
  }
  window.dispatchEvent(new CustomEvent<ComposerPrefill>(COMPOSER_PREFILL_EVENT, { detail }))
}

export function consumeComposerPrefill(ownerId: string | null | undefined): NewChatBrief | null {
  if (typeof window === "undefined") return null
  try {
    // Check the owner before reading any text, then validate the payload
    // again in case a previous write only partially succeeded.
    if (!ownerId || window.sessionStorage.getItem(COMPOSER_PREFILL_OWNER) !== ownerId) return null
    const raw = window.sessionStorage.getItem(COMPOSER_PREFILL_KEY)
    if (!raw) return null
    window.sessionStorage.removeItem(COMPOSER_PREFILL_OWNER)
    return newChatPrefill(JSON.parse(raw), ownerId)
  } catch {
    return null
  } finally {
    clearComposerPrefill()
  }
}

/** Brief handed to skill-creator when a chat is turned into a skill. */
export function skillFromChatPrompt(title: string, chatId: string): string {
  const name = (title || "").trim() || "este chat"
  return [
    `Convierte la conversación «${name}» (ID de sesión ${chatId}) en una habilidad reutilizable.`,
    "Recupera esa conversación, resume el procedimiento que seguimos, los criterios de calidad y el formato de salida,",
    "propón un nombre corto y una descripción, y cuando la confirme guárdala con save_skill.",
  ].join(" ")
}

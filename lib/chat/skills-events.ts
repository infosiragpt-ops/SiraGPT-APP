/**
 * Cross-surface signals for Agent Skills (claude.ai style):
 *
 *  - `sira:skills-changed` — Ajustes → Skills created, installed, switched
 *    off or deleted a skill; the composer reloads «+ → Skills» and «/».
 *  - «Probar» — Descubrir hands a skill to the chat: it is stored for the
 *    next composer mount (the chat may not be mounted yet) and also
 *    announced live for an already-open composer.
 */

import type { ChatSkillSummary } from "@/lib/api"

export const SKILLS_CHANGED_EVENT = "sira:skills-changed"
export const TRY_SKILL_EVENT = "sira:try-skill"
const TRY_SKILL_KEY = "sira:try-skill:v2"
const TRY_SKILL_OWNER = "sira:try-skill:owner"
const TRY_SKILL_TTL_MS = 5 * 60 * 1000

export function emitSkillsChanged() {
  if (typeof window === "undefined") return
  window.dispatchEvent(new CustomEvent(SKILLS_CHANGED_EVENT))
}

type Trial = { skill: ChatSkillSummary; at: number; ownerId: string }

export function trialSkill(value: unknown, ownerId: string | null | undefined, now = Date.now()): ChatSkillSummary | null {
  const trial = value as Partial<Trial> | null
  if (!trial || !ownerId?.trim() || trial.ownerId !== ownerId ||
      typeof trial.at !== "number" || !Number.isSafeInteger(trial.at) ||
      trial.at > now || now - trial.at > TRY_SKILL_TTL_MS) return null
  const skill = trial.skill
  if (!skill || typeof skill.name !== "string" || !skill.name.trim() ||
      typeof skill.title !== "string" || typeof skill.description !== "string" ||
      !["builtin", "catalog", "biblioteca"].includes(skill.source)) return null
  return skill
}

export function requestTrySkill(skill: ChatSkillSummary, ownerId: string) {
  if (typeof window === "undefined") return
  const detail: Trial = { skill, ownerId, at: Date.now() }
  if (!trialSkill(detail, ownerId)) return
  clearTrySkill()
  try {
    window.sessionStorage.setItem(TRY_SKILL_KEY, JSON.stringify(detail))
    window.sessionStorage.setItem(TRY_SKILL_OWNER, ownerId)
  } catch {
    /* private mode: the live event below still reaches an open composer */
  }
  window.dispatchEvent(new CustomEvent<Trial>(TRY_SKILL_EVENT, { detail }))
}

export function clearTrySkill() {
  if (typeof window === "undefined") return
  for (const key of [TRY_SKILL_OWNER, TRY_SKILL_KEY, "sira:try-skill"]) {
    try { window.sessionStorage.removeItem(key) } catch { /* private mode */ }
  }
}

/** Only a remounted composer needs the persisted fallback. An account
 * change discards the pending selection without loading the other catalog. */
export function consumeTrySkill(ownerId: string | undefined | null, now = Date.now()): ChatSkillSummary | null {
  if (typeof window === "undefined") return null
  try {
    if (!ownerId || window.sessionStorage.getItem(TRY_SKILL_OWNER) !== ownerId) return null
    const raw = window.sessionStorage.getItem(TRY_SKILL_KEY)
    return raw ? trialSkill(JSON.parse(raw), ownerId, now) : null
  } catch {
    return null
  } finally {
    clearTrySkill()
  }
}

/** Client copy of the server's SKILL.md export, for «Descargar». */
export function skillToMarkdown(skill: { name: string; description?: string; body?: string }): string {
  const description = String(skill.description || "").replace(/\n/g, " ")
  return `---\nname: ${skill.name}\ndescription: ${description}\n---\n\n${String(skill.body || "").trim()}\n`
}

export const SKILL_NEW_CHAT_EVENT = "sira:skill-new-chat"

/**
 * «Probar» / «Crear con SiraGPT»: close Ajustes, open a fresh chat and put
 * the skill in the composer (the sidebar owns both the dialog and new chat).
 */
export function startChatWithSkill(skill: ChatSkillSummary, ownerId: string) {
  if (typeof window === "undefined" || !ownerId?.trim()) return
  requestTrySkill(skill, ownerId)
  openSkillChat(skill)
}

/** Request navigation alone. A skill attached to a scoped draft must
 * wait for the destination to accept that draft before it is selected. */
export function openSkillChat(skill: ChatSkillSummary) {
  if (typeof window === "undefined") return
  window.dispatchEvent(new CustomEvent<ChatSkillSummary>(SKILL_NEW_CHAT_EVENT, { detail: skill }))
}

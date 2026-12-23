"use client"

/**
 * Agent Skills in the composer («+ → Skills»), claude.ai style.
 *
 * The catalog (built-in document skills + the user's Biblioteca) is fetched
 * lazily the first time the menu opens and cached for the session. Picked
 * skills ride the NEXT turn only (`skills: [name]` on /api/ai/generate) and
 * are cleared after send, like Claude's skill chips.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"

import { apiClient, type ChatSkillSummary } from "@/lib/api"
import { clearTrySkill, consumeTrySkill, trialSkill, SKILLS_CHANGED_EVENT, TRY_SKILL_EVENT } from "@/lib/chat/skills-events"

export const MAX_COMPOSER_SKILLS = 3

export type ComposerSkillsStatus = "idle" | "loading" | "ready" | "error"

export type ComposerSkills = {
  catalog: ChatSkillSummary[]
  status: ComposerSkillsStatus
  selected: ChatSkillSummary[]
  selectedNames: string[]
  isSelected: (name: string) => boolean
  toggle: (skill: ChatSkillSummary) => void
  select: (skill: ChatSkillSummary) => void
  remove: (name: string) => void
  clear: () => void
  ensureLoaded: () => void
  reload: () => void
}

/** Built-ins shown instantly (and when the API is unreachable). */
export const BUILTIN_COMPOSER_SKILLS: ChatSkillSummary[] = [
  { name: "docx", title: "Word", description: "Documentos Word (.docx) con formato profesional.", source: "builtin" },
  { name: "pptx", title: "PowerPoint", description: "Presentaciones .pptx con diseño profesional.", source: "builtin" },
  { name: "xlsx", title: "Excel", description: "Hojas de cálculo .xlsx: fórmulas y formato.", source: "builtin" },
  { name: "pdf", title: "PDF", description: "Leer, crear, combinar y editar PDF.", source: "builtin" },
  { name: "csv", title: "CSV", description: "Limpiar y analizar datos en CSV.", source: "builtin" },
]

export function toggleSkillSelection(current: ChatSkillSummary[], skill: ChatSkillSummary, max = MAX_COMPOSER_SKILLS): ChatSkillSummary[] {
  if (current.some((s) => s.name === skill.name)) return current.filter((s) => s.name !== skill.name)
  const next = current.concat(skill)
  return next.length > max ? next.slice(next.length - max) : next
}

export function filterSkills(catalog: ChatSkillSummary[], query: string): ChatSkillSummary[] {
  const q = query.trim().toLowerCase()
  if (!q) return catalog
  return catalog.filter((s) => `${s.name} ${s.title} ${s.description}`.toLowerCase().includes(q))
}

export function useComposerSkills(ownerId: string | undefined | null, chatId: string | null) {
  // Object identity distinguishes A → B → A from one uninterrupted session.
  const owner = useMemo(() => ({ id: ownerId }), [ownerId])
  const scope = useMemo(() => ({ owner, chatId }), [owner, chatId])
  const current = useRef<typeof scope | null>(null)
  const previous = useRef<typeof scope | null>(null)
  const promotion = useRef<{ source: typeof scope; id: string } | null>(null)
  const pending = useRef<unknown>(null)
  const [catalog, setCatalog] = useState<ChatSkillSummary[]>(BUILTIN_COMPOSER_SKILLS)
  const [status, setStatus] = useState<ComposerSkillsStatus>("idle")
  const [selected, setSelected] = useState<ChatSkillSummary[]>([])
  const inFlight = useRef<{ owner: typeof owner } | null>(null)

  const load = useCallback(() => {
    if (!owner.id || current.current?.owner !== owner || inFlight.current) return
    const request = { owner }
    inFlight.current = request
    setStatus("loading")
    apiClient
      .listChatSkills()
      .then((res) => {
        if (request !== inFlight.current || current.current?.owner !== owner) return
        // The server already drops switched-off skills: an empty list means
        // «no active skills», so it replaces the built-in placeholder.
        const list = Array.isArray(res?.skills) ? res.skills.filter((s) => s && typeof s.name === "string") : []
        setCatalog(list)
        setStatus("ready")
      })
      .catch(() => {
        if (request === inFlight.current && current.current?.owner === owner) setStatus("error")
      })
      .finally(() => {
        if (request === inFlight.current) inFlight.current = null
      })
  }, [owner])

  const ensureLoaded = useCallback(() => {
    if (status === "idle") load()
  }, [load, status])

  const toggle = useCallback((skill: ChatSkillSummary) => {
    if (current.current === scope) setSelected(items => toggleSkillSelection(items, { ...skill }))
  }, [scope])

  // Pick a skill without toggling it off when it is already chosen («Probar», «/»).
  const select = useCallback((skill: ChatSkillSummary) => {
    if (current.current === scope) setSelected(items =>
      items.some(s => s.name === skill.name) ? items : toggleSkillSelection(items, { ...skill }))
  }, [scope])

  // Ajustes → Skills changed something: refresh the catalog the next time
  // (or right now, when it was already loaded) so «+ → Skills» and «/» match.
  const statusRef = useRef(status)
  statusRef.current = status
  useEffect(() => {
    const onChanged = () => {
      if (statusRef.current === "idle") return
      if (current.current?.owner !== owner) return
      inFlight.current = null
      load()
    }
    window.addEventListener(SKILLS_CHANGED_EVENT, onChanged)
    return () => window.removeEventListener(SKILLS_CHANGED_EVENT, onChanged)
  }, [load, owner])

  // Never apply «Probar» to the source chat. An already mounted composer
  // must witness the handoff. Storage covers a remount in the same tab.
  useLayoutEffect(() => {
    const prior = previous.current
    previous.current = current.current = scope
    if (prior && prior.owner !== owner) {
      inFlight.current = null
      setCatalog(BUILTIN_COMPOSER_SKILLS)
      setStatus("idle")
    }
    const move = promotion.current
    promotion.current = null
    if (prior && prior !== scope && !(move?.source === prior && prior.owner === owner && move.id === chatId)) {
      setSelected([])
    }
    const brief = pending.current
    pending.current = null
    if (owner.id && !chatId && (brief || !prior)) {
      const stored = consumeTrySkill(owner.id)
      const skill = brief ? trialSkill(brief, owner.id) : stored
      if (skill) select(skill)
    } else {
      clearTrySkill()
    }
    function onTry(event: Event) {
      const detail: unknown = (event as CustomEvent).detail
      const skill = trialSkill(detail, owner.id)
      if (skill && chatId) {
        pending.current = detail
        return
      }
      clearTrySkill()
      if (skill) select(skill)
    }
    window.addEventListener(TRY_SKILL_EVENT, onTry)
    return () => {
      current.current = null
      window.removeEventListener(TRY_SKILL_EVENT, onTry)
    }
  }, [scope, owner, chatId, select])

  const remove = useCallback((name: string) => {
    if (current.current === scope) setSelected(items => items.filter(s => s.name !== name))
  }, [scope])

  const clear = useCallback(() => {
    if (current.current === scope) setSelected([])
  }, [scope])

  // A file preflight can outlive this selection. Each pick has its own
  // identity, so removing and re-adding the same skill is a fresh choice.
  const consume = useCallback(() => {
    if (current.current !== scope || !selected.length) return
    setSelected(items => items.filter(item => !selected.includes(item)))
  }, [scope, selected])

  // The acknowledgement callback belongs to the original home composer.
  // Only its named temporary chat can pass a follow-up to the real chat.
  const bind = useCallback((id: string, temporary: string | null = null) => {
    const from = current.current
    if (!owner.id || !from || from.owner !== owner || !id || id.startsWith("temp-chat-")) return
    if (temporary === null ? from !== scope || !!from.chatId
      : !temporary.startsWith("temp-chat-") || from.chatId !== temporary) return
    promotion.current = { source: from, id }
  }, [scope, owner])

  const selectedNames = useMemo(() => selected.map((s) => s.name), [selected])
  const isSelected = useCallback((name: string) => selectedNames.includes(name), [selectedNames])

  return {
    bind,
    consume,
    catalog,
    status,
    selected,
    selectedNames,
    isSelected,
    toggle,
    select,
    remove,
    clear,
    ensureLoaded,
    reload: load,
  }
}

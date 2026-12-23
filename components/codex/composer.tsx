"use client"

// codex/composer — the Replit-Agent-style composer for Codex V2 (feature 12):
// autonomous build placeholder, attachments, "Power"
// tier selector, mic dictation, send/stop. Mobile-first: anchored at the
// bottom, ≥44px touch targets, 16px textarea (no iOS zoom). Owns its own input
// state; the panel handles the actual run creation/cancel.

import React, { useRef, useState } from "react"
import clsx from "clsx"
import { toast } from "sonner"
import { useTranslations } from "next-intl"
import { Plus, Send, Square, Loader2, Paperclip, X } from "lucide-react"
import { PowerSelector } from "./power-selector"
import { DictationButton } from "./dictation-button"
import { PlanToggle } from "./plan-toggle"
import { DEFAULT_TIER, type CodexTier } from "@/lib/codex/model-tiers"

export interface ComposerAttachment { name: string; content: string }
export interface ComposerSendPayload { prompt: string; planOnly: boolean; tier: CodexTier; attachments: ComposerAttachment[] }

export type ComposerSendResult = void | "not-started" | "unconfirmed"

export interface ComposerProps {
  disabled?: boolean
  busy?: boolean
  /** A run is streaming → show Stop instead of Send. */
  active?: boolean
  locale?: string
  showPlanToggle?: boolean
  /** APPS surface uses a stronger multi-layer build placeholder + default Power tier. */
  surface?: "code" | "apps"
  onSend: (payload: ComposerSendPayload) => ComposerSendResult | Promise<ComposerSendResult>
  onStop?: () => void | Promise<void>
}

// Mirrors the run route and the adapter. The final check includes all instructions.
export const MAX_PLAN_CHARS = 20_000

export function Composer({
  disabled,
  busy,
  active,
  locale,
  showPlanToggle = false,
  surface = "code",
  onSend,
  onStop,
}: ComposerProps) {
  const t = useTranslations("codex")
  const [prompt, setPrompt] = useState("")
  const [tier, setTier] = useState<CodexTier>(surface === "apps" ? "power" : DEFAULT_TIER)
  const [planOnly, setPlanOnly] = useState(false)
  const [attachments, setAttachments] = useState<ComposerAttachment[]>([])
  const taRef = useRef<HTMLTextAreaElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  function autoResize() {
    const ta = taRef.current
    if (!ta) return
    ta.style.height = "auto"
    ta.style.height = `${Math.min(ta.scrollHeight, 160)}px`
  }

  // These refs survive the project bootstrap but disappear with the
  // owner/project keyed composer on a manual switch.
  const readingRef = useRef(false)
  const submitting = useRef(false)
  const edits = useRef(0)
  const [reading, setReading] = useState(false)
  const [saved, setSaved] = useState<Array<{ draft: ComposerSendPayload; reason: "earlierDraft" | "deliveryUnknown" | "otherDraft" }>>([])
  const uncertainEdit = useRef(-1)
  const prior = saved[0]
  const hasDraft = Boolean(prompt || attachments.length)
  const reviewOnly = attachments.length > 0 && !prompt.trim()
  const readError = () => toast.error(t("composer.filesTooLong", { limit: MAX_PLAN_CHARS }))

  async function onFiles(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files || [])
    e.target.value = ""
    if (!files.length || disabled || readingRef.current) return
    // Reject oversized batches before buffering their contents. UTF-8
    // needs at most three bytes per UTF-16 code unit, plus a possible BOM.
    const bytes = files.reduce((sum, file) => sum + file.size, 0)
    if (bytes > 3 * (MAX_PLAN_CHARS + files.length) || files.length * 10 > MAX_PLAN_CHARS) return readError()
    readingRef.current = true
    edits.current++
    setReading(true)
    let length = attachments.reduce((n, item) => n + item.content.length + item.name.length + 9, 0)
    const added: ComposerAttachment[] = []
    try {
      for (const file of files) {
        if (!fileRef.current) return
        try {
          const text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer())
          if (!fileRef.current) return
          if (text.includes("\0") || /[\u0000-\u001F\u007F-\u009F\u2028-\u202E\u2066-\u2069]/u.test(file.name)) throw new Error("invalid_text")
          length += text.length + file.name.length + 9
          if (length > MAX_PLAN_CHARS) return readError()
          added.push({ name: file.name, content: text })
        } catch {
          if (fileRef.current) toast.error(t("errors.readFile", { name: file.name }))
          return
        }
      }
      setAttachments(cur => [...cur, ...added])
    } finally {
      readingRef.current = false
      if (fileRef.current) setReading(false)
    }
  }

  function restore(draft: ComposerSendPayload) {
    edits.current++
    setPrompt(draft.prompt)
    setAttachments(draft.attachments)
    setPlanOnly(draft.planOnly)
    setTier(draft.tier)
    taRef.current?.focus()
    requestAnimationFrame(autoResize)
  }

  function openDraft() {
    if (!prior || readingRef.current || disabled || busy || submitting.current) return
    const current = { prompt, attachments, planOnly, tier }
    const reason = uncertainEdit.current === edits.current ? "deliveryUnknown" : "otherDraft"
    const rest = saved.slice(1)
    if (hasDraft) rest.push({ draft: current, reason })
    setSaved(rest)
    restore(prior.draft)
    uncertainEdit.current = prior.reason === "deliveryUnknown" ? edits.current : -1
  }

  async function submit() {
    if (active || busy || disabled || reading || readingRef.current || submitting.current) return
    if (!prompt.trim() && attachments.length === 0) return
    const draft = { prompt, planOnly, tier, attachments }
    const revision = edits.current
    submitting.current = true
    setPrompt("")
    setAttachments([])
    if (taRef.current) taRef.current.style.height = "auto"
    let result: ComposerSendResult
    try {
      // Files alone may suggest work, but cannot request an autonomous build.
      result = await onSend({ ...draft, prompt: prompt.trim(), planOnly: planOnly || reviewOnly })
    } catch {
      result = "unconfirmed"
    } finally {
      submitting.current = false
    }
    if (!taRef.current || !result) return
    if (result === "not-started" && revision === edits.current && !readingRef.current) restore(draft)
    else setSaved(current => [...current, { draft, reason: result === "unconfirmed" ? "deliveryUnknown" : "earlierDraft" }])
  }

  return (
    <div className="border-t border-white/10 p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] sm:p-3">
      {prior && (
        <div className="mb-2 flex flex-wrap items-center gap-x-3 rounded-lg bg-white/5 px-3 py-2 text-sm text-zinc-200">
          <p role="status" className="basis-full">
            {t(`composer.${prior.reason}`)}
            {saved.length > 1 && " " + t("composer.draftCount", { count: saved.length })}
          </p>
          <button type="button" disabled={reading || disabled || busy}
            onClick={openDraft}
            className="min-h-10 font-medium underline underline-offset-4 disabled:opacity-50">
            {t(hasDraft ? "composer.swapDrafts" : "composer.restoreDraft")}
          </button>
          {saved.length > 1 && (
            <button type="button" className="min-h-10 text-zinc-300 hover:text-white"
              onClick={() => setSaved([...saved.slice(1), prior])}>{t("composer.nextDraft")}</button>
          )}
          <button type="button" className="min-h-10 text-zinc-300 hover:text-white"
            onClick={() => setSaved(cur => cur.slice(1))}>{t("composer.discardDraft")}</button>
        </div>
      )}
      {reading && <p role="status" className="mb-2 px-1 text-xs text-zinc-300">{t("composer.reading")}</p>}
      {reviewOnly && <p role="status" className="mb-2 px-1 text-xs text-zinc-300">{t("composer.filesPlan")}</p>}
      {attachments.length > 0 && (
        <div className="mb-2 flex max-h-28 flex-wrap gap-1.5 overflow-y-auto">
          {attachments.map((a, i) => (
            <span key={i} className="flex min-w-0 max-w-full items-center gap-1 rounded-md bg-white/5 px-2 py-1 text-xs text-zinc-300">
              <Paperclip className="h-3 w-3 shrink-0" /> <span className="truncate" title={a.name}>{a.name}</span>
              <button type="button" disabled={reading} aria-label={t("composer.removeFile", { name: a.name })} onClick={() => { edits.current++; setAttachments(cur => cur.filter((_, j) => j !== i)) }} className="grid h-8 w-8 shrink-0 place-items-center text-zinc-300 hover:text-white"><X className="h-4 w-4" /></button>
            </span>
          ))}
        </div>
      )}

      <div className="rounded-2xl border border-white/10 bg-white/5 p-2">
        <textarea
          ref={taRef}
          data-codex-composer
          value={prompt}
          onChange={(e) => { edits.current++; setPrompt(e.target.value); autoResize() }}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing || e.keyCode === 229) return
            // Enter in a draft must never stop the run shown alongside it.
            if (active || busy || disabled) return
            e.preventDefault()
            if (!e.repeat) submit()
          }}
          placeholder={
            surface === "apps"
              ? t("composer.placeholderApps")
              : t("composer.placeholder")
          }
          rows={1}
          disabled={disabled}
          className="max-h-40 w-full resize-none bg-transparent px-1 text-zinc-100 outline-none placeholder:text-zinc-600"
          style={{ fontSize: 16 }}
        />

        <div className="mt-1 flex flex-wrap items-center gap-2">
          <input ref={fileRef} type="file" accept=".txt,.md,.json,.csv,.js,.ts,.tsx,.py,.html,.css" multiple className="hidden" onChange={onFiles} />
          <button type="button" disabled={reading || disabled} onClick={() => fileRef.current?.click()} aria-label={t("composer.attach")} className="flex h-9 min-h-[44px] w-9 min-w-[44px] items-center justify-center rounded-lg text-zinc-400 hover:bg-white/5 sm:min-h-0 sm:min-w-0">
            <Plus className="h-5 w-5" />
          </button>
          {showPlanToggle && <PlanToggle active={planOnly} onToggle={value => { edits.current++; setPlanOnly(value) }} />}
          <PowerSelector value={tier} onChange={value => { edits.current++; setTier(value) }} />
          <div className="ml-auto flex items-center gap-1.5">
            <DictationButton locale={locale} onTranscript={(t) => { edits.current++; setPrompt((p) => (p ? `${p} ${t}` : t)); autoResize() }} />
            <button
              type="button"
              onClick={active ? () => void onStop?.() : submit}
              disabled={busy || (!active && (disabled || reading || (!prompt.trim() && attachments.length === 0)))}
              aria-label={active ? t("composer.stop") : t("composer.send")}
              className={clsx("flex h-9 min-h-[44px] w-11 items-center justify-center rounded-xl text-white disabled:opacity-40 sm:min-h-0", active ? "bg-red-600 hover:bg-red-500" : "bg-violet-600 hover:bg-violet-500")}
            >
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : active ? <Square className="h-4 w-4" /> : <Send className="h-4 w-4" />}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

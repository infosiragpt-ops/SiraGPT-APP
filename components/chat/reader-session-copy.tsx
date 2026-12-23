"use client"

import { useLayoutEffect, useRef, useState } from "react"
import { useLocale, useTranslations } from "next-intl"
import { History, RotateCw } from "lucide-react"
import { captureAuthSession, isAuthSessionCurrent } from "@/lib/authenticated-fetch"
import { COPY_LIFETIME, decodeReaderCopy, type ReaderCopy } from "@/lib/chat/reader-snapshot"
import { localReaderCopy, type LocalCopy, type ReaderScope } from "@/lib/chat/reader-store"
import "./reader-session-copy.css"

type Props = ReaderScope & {
  canSave: boolean
  hasWork: boolean
  hasNewWork?: () => boolean
  prepare: () => { data: string }
  onResume: (copy: ReaderCopy) => void
}
type Notice = "saved" | "removed" | "unsafe" | "changed" | "session" | "unavailable"

function dateLabel(date: number, locale: string) {
  return new Date(date).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" })
}

export function ReadingAge({ readAt, onRefresh }: { readAt: number; onRefresh: () => void }) {
  const t = useTranslations("readerCopy")
  const locale = useLocale()
  return (
    <div className="reader-age" data-testid="reader-age">
      <span>{t("local", { date: dateLabel(readAt, locale) })}</span>
      <button type="button" aria-label={t("refreshWeb")} onClick={onRefresh}><RotateCw />{t("refresh")}</button>
    </div>
  )
}

// Mounted only inside the saved panel, keyed by account and conversation.
// A second browser tab can replace or delete the same record at any time.
export function ReaderSessionCopy({ owner, chatId, canSave, hasWork, hasNewWork, prepare, onResume }: Props) {
  const t = useTranslations("readerCopy")
  const locale = useLocale()
  const [session] = useState(captureAuthSession)
  const [stored, setStored] = useState<LocalCopy | null>(null)
  const [busy, setBusy] = useState(true)
  const [notice, report] = useState<Notice | null>(null)
  const [generation, refresh] = useState(0)
  const active = useRef<AbortController | null>(null)
  const copy = stored?.copy
  const blocked = notice === "changed" || notice === "session" || notice === "unavailable"
  const status = notice === "removed" || notice === "saved"

  useLayoutEffect(() => {
    const lifetime = new AbortController()
    active.current = lifetime
    const current = () => isAuthSessionCurrent(session)
    setBusy(true)
    report(null)
    setStored(null)
    void localReaderCopy({ owner, chatId }, { method: "read" }, lifetime.signal, current)
      .then(value => {
        if (lifetime.signal.aborted) return
        if (current()) setStored(value)
        else report("session")
      }, () => {
        if (!lifetime.signal.aborted) report(current() ? "unavailable" : "session")
      }).finally(() => { if (!lifetime.signal.aborted) setBusy(false) })
    return () => {
      lifetime.abort()
      active.current = null
    }
  }, [owner, chatId, generation, session])

  function describe(value: ReaderCopy) {
    return t("info", { tabs: value.tabs.length, links: value.selected.length, notes: value.book.quotes.length })
  }

  async function act(method: "save" | "resume" | "remove") {
    const signal = active.current?.signal
    if (!signal || signal.aborted || busy || blocked) return
    const current = () => isAuthSessionCurrent(session)
    if (!current()) { report("session"); return }
    const scope = { owner, chatId }
    const expected = stored?.revision ?? null
    setBusy(true)
    report(null)
    try {
      let result: LocalCopy | null
      if (method === "save") {
        // A pinned reading can outlive the tab it came from. Disclose the
        // addresses in the exact payload to be written, including redirects.
        let payload: string, snapshot: ReaderCopy
        try {
          payload = prepare().data
          snapshot = decodeReaderCopy(payload)
        } catch { report("unsafe"); return }
        const addresses = new Set(snapshot.tabs.map(tab => tab.entry.request.value))
        for (const source of snapshot.selected) addresses.add(source.url)
        for (const reading of snapshot.book.readings) addresses.add(reading.url)
        const prompts = [t("authorize"), stored && t("overwrite"), describe(snapshot), ...addresses]
        if (!window.confirm(prompts.filter(Boolean).join("\n\n"))) return
        result = await localReaderCopy(scope, { method: "write", expected, payload }, signal, current)
      } else if (method === "remove") {
        if (!expected || !window.confirm(t("erase"))) return
        result = await localReaderCopy(scope, { method: "remove", expected }, signal, current)
      } else {
        if (!copy || (hasWork && !window.confirm(t("replaceTabs")))) return
        result = await localReaderCopy(scope, { method: "read" }, signal, current)
        if (!result?.copy || result.revision !== expected) throw new Error("changed")
      }
      if (signal.aborted) return
      if (!current()) { report("session"); return }
      if (method === "resume" && result?.copy) {
        // Consent given before the read does not cover a new pin or tab result.
        if (hasNewWork?.()) {
          if (!window.confirm(t("replaceTabs")) || signal.aborted) return
          if (!current()) { report("session"); return }
        }
        onResume(result.copy)
        return
      }
      setStored(result)
      report(method === "save" ? "saved" : "removed")
    } catch (cause) {
      if (signal.aborted) return
      if (!current()) report("session")
      else report(cause instanceof Error && cause.message === "changed" ? "changed" : "unavailable")
    } finally {
      if (!signal.aborted) setBusy(false)
    }
  }

  if (!canSave && !stored && !notice) return null
  return (
    <section data-testid="reader-copy" aria-label={t("title")} aria-busy={busy} className="reader-copy">
      <strong><History />{t("title")}</strong>
      {!blocked && (copy ? (
        <p>{describe(copy)}<br />{t("expires", { date: dateLabel(copy.savedAt + COPY_LIFETIME, locale) })}</p>
      ) : stored ? <p role="alert">{t("invalid")}</p> : canSave && <p>{t("details")}</p>)}
      {notice && <p role={status ? "status" : "alert"}>{t(notice)}</p>}
      <div>
        {blocked ? notice !== "session" &&
          <button type="button" disabled={busy} onClick={() => refresh(x => x + 1)}>{t("reload")}</button> : (
          <>
            {copy && <button type="button" disabled={busy} onClick={() => void act("resume")}>{t("restore")}</button>}
            {canSave && <button type="button" disabled={busy}
              onClick={() => void act("save")}>{t(stored ? "replace" : "save")}</button>}
            {stored && <button type="button" disabled={busy} onClick={() => void act("remove")}>{t("remove")}</button>}
          </>
        )}
      </div>
    </section>
  )
}

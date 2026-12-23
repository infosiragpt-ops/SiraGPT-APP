"use client"

import { useLayoutEffect, useRef, type KeyboardEvent } from "react"
import { useTranslations } from "next-intl"
import { CircleAlert, Globe, Search, X } from "lucide-react"
import { PensandoBars } from "@/components/pensando-bars"
import type { ReaderSession, ReaderTab } from "@/lib/chat/reader-tabs"
import "./reader-tabs.css"

type Props = {
  session: ReaderSession
  prefix: string
  onSelect: (id: number) => void
  onRemove: (id: number) => void
}

function tabLabel(tab: ReaderTab) {
  const entry = tab.history.entries[tab.history.index]
  const request = tab.pending ?? tab.error?.retry ?? entry?.request
  if (!request) return ""
  if (request.kind === "page") {
    try { return new URL(request.value).hostname.replace(/^www\./, "") }
    catch { return "" }
  }
  return request.value.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, " ").trim().slice(0, 100)
}

export function ReaderTabs({ session, prefix, onSelect, onRemove }: Props) {
  const t = useTranslations("reader")
  const bar = useRef<HTMLDivElement>(null)
  const { active, tabs } = session
  useLayoutEffect(() => {
    const element = bar.current?.querySelector('[aria-selected="true"]')?.parentElement
    element?.scrollIntoView({ block: "nearest", inline: "nearest" })
  }, [active, tabs.length])

  function keyboard(event: KeyboardEvent, i: number) {
    if (event.ctrlKey || event.altKey || event.metaKey || event.nativeEvent.isComposing) return
    const target = event.key === "ArrowLeft" ? i - 1 : event.key === "ArrowRight" ? i + 1 :
      event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : null
    if (target === null && event.key !== "Delete") return
    event.preventDefault()
    event.stopPropagation()
    if (target === null) onRemove(tabs[i].id)
    else {
      const id = tabs[(target + tabs.length) % tabs.length].id
      onSelect(id)
      document.getElementById(prefix + "-tab-" + id)?.focus({ preventScroll: true })
    }
  }
  return <div ref={bar} className="reader-tabs" role="tablist" aria-label={t("tabList")}>
    {tabs.map((tab, i) => {
      const current = active === tab.id
      const label = tabLabel(tab) || t("blankTab")
      const data = tab.history.entries[tab.history.index]?.data
      const Icon = tab.error ? CircleAlert : data?.kind === "search" ? Search : Globe
      return <div key={tab.id} role="presentation" data-current={current}>
        <button type="button" role="tab" aria-selected={current} id={prefix + "-tab-" + tab.id}
          title={label} aria-controls={current ? prefix + "-view" : undefined}
          aria-label={t("tabName", { n: i + 1, name: label })}
          data-reader-tab={tab.id} tabIndex={current ? 0 : -1}
          onKeyDown={event => keyboard(event, i)} onClick={() => onSelect(tab.id)}
          onAuxClick={event => { if (event.button === 1) { event.preventDefault(); onRemove(tab.id) } }}>
          {tab.pending ? <PensandoBars size={14} /> : <Icon aria-hidden />}
          <bdi dir="auto">{label}</bdi>
        </button>
        <button type="button" data-reader-close={tab.id} aria-label={t("closeTab", { n: i + 1, name: label })}
          title={t("closeTab", { n: i + 1, name: label })} onClick={() => onRemove(tab.id)}><X /></button>
      </div>
    })}
  </div>
}

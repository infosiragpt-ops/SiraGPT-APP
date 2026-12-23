"use client"

import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react"
import { useTranslations } from "next-intl"
import { ChevronDown, ChevronUp, X } from "lucide-react"
import { indexPage } from "@/lib/chat/find-in-page"

type Find = ReturnType<typeof indexPage>

function highlight(key: string, ranges: Range[]) {
  if (!ranges.length || typeof Highlight !== "function" || !globalThis.CSS?.highlights) return
  const mark = new Highlight(...ranges)
  mark.priority = ranges.length === 1 ? 2 : 1
  CSS.highlights.set(key, mark)
  return () => {
    if (CSS.highlights.get(key) === mark) CSS.highlights.delete(key)
  }
}

export type FindTarget = { query: string; index: number }
export function ReaderFind({ article, input, initial, onClose }: {
  initial?: FindTarget
  article: RefObject<HTMLDivElement>
  input: RefObject<HTMLInputElement>
  onClose: () => void
}) {
  const t = useTranslations("reader")
  const [index, setIndex] = useState(0)
  const [query, setQuery] = useState("")
  const [{ matches, more }, setResults] = useState<ReturnType<Find>>({ matches: [], more: false })
  const search = useRef<Find | null>(null)
  const current = matches[index]
  const count = matches.length
  const step = (delta: number) => { if (count) setIndex(i => (i + delta + count) % count) }

  // On a cross-tab jump the article is a later sibling being mounted in
  // this same commit. Its ref may still be empty during our layout effect.
  // Read it after all refs and the tab's saved scroll position are in place.
  useEffect(() => {
    const root = article.current
    if (!root) return
    search.current = indexPage(root)
    if (initial) {
      const results = search.current(initial.query)
      setResults(results)
      setQuery(initial.query)
      setIndex(results.matches[initial.index] ? initial.index : 0)
    }
    input.current?.focus({ preventScroll: true })
    // React may remount a Markdown link when the parent rerenders.
    const observer = new MutationObserver(() => {
      search.current = indexPage(root)
      setResults(search.current(input.current?.value ?? ""))
      setIndex(0)
    })
    observer.observe(root, { childList: true, characterData: true, subtree: true })
    return () => observer.disconnect()
  }, [article, input, initial])

  useLayoutEffect(() => highlight("sira-reader-all", matches), [matches])
  useLayoutEffect(() => {
    if (!current) return
    const scroll = article.current?.closest<HTMLElement>(".reader-content")
    if (scroll) {
      const area = scroll.getBoundingClientRect()
      const box = current.getBoundingClientRect()
      if (box.top < area.top || box.bottom > area.bottom) scroll.scrollTop += box.top - area.top - area.height / 3
    }
    const cleanup = highlight("sira-reader-current", [current])
    if (cleanup) return cleanup
    // Older engines can still show the current location with a native
    // selection. Don't clear another selection the user made later.
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(current)
    return () => {
      if (selection?.rangeCount && selection.getRangeAt(0) === current) selection.removeAllRanges()
    }
  }, [article, current])

  return <div className="reader-find" role="search" aria-label={t("find")} data-testid="reader-find">
    <input ref={input} type="text" aria-label={t("find")} autoComplete="off" maxLength={160} placeholder={t("find")}
      value={query} spellCheck={false} onChange={e => {
        const text = e.currentTarget.value
        setQuery(text)
        setIndex(0)
        if (search.current) setResults(search.current(text))
      }} onKeyDown={e => {
        if (e.key !== "Enter" || e.nativeEvent.isComposing) return
        e.preventDefault()
        e.stopPropagation()
        step(e.shiftKey ? -1 : 1)
      }} />
    <span role="status">{!query.trim() ? "" : !count ? t("noMatch") :
      t("matchCount", { index: index + 1, count: count + (more ? "+" : "") })}</span>
    <button type="button" className="workspace-icon" disabled={count < 2} aria-label={t("prevMatch")} onClick={() => step(-1)}><ChevronUp /></button>
    <button type="button" className="workspace-icon" disabled={count < 2} aria-label={t("nextMatch")} onClick={() => step(1)}><ChevronDown /></button>
    <button type="button" className="workspace-icon" aria-label={t("closeFind")} onClick={onClose}><X /></button>
  </div>
}

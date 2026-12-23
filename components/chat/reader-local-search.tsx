"use client"

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react"
import { useTranslations } from "next-intl"
import { CornerDownLeft, Search, X } from "lucide-react"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { PensandoBars } from "@/components/pensando-bars"
import { indexExcerpts, MAX_MATCHES } from "@/lib/chat/find-in-page"
import type { OpenArticle } from "@/lib/chat/reader-tabs"
import { ReaderBody } from "./reader-body"
import type { FindTarget } from "./reader-find"
import "./reader-local-search.css"

type Index = ReturnType<typeof indexExcerpts>
type Props = {
  articles: OpenArticle[]
  initial: string
  jump: (item: OpenArticle, target: FindTarget) => boolean
  dismiss: () => void
}

const BATCH = 8

export function ReaderLocalSearch({ articles, initial, jump, dismiss }: Props) {
  const t = useTranslations("reader")
  const [query, setQuery] = useState(initial)
  const [indexes, setIndexes] = useState<Index[]>([])
  const [limits, setLimits] = useState<Record<number, number>>({})
  const [changed, setChanged] = useState(false)
  const scanner = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const pending = articles[indexes.length]
  const searching = Boolean(query.trim())

  // Render only one passive article at a time. The snapshot is fixed on
  // opening so a late network response cannot move the target under a click.
  useEffect(() => {
    if (!pending) return
    const frame = requestAnimationFrame(() => {
      if (!scanner.current) return
      const search = indexExcerpts(scanner.current)
      setIndexes(previous => [...previous, search])
    })
    return () => cancelAnimationFrame(frame)
  }, [pending])

  const groups = useMemo(() => !searching || pending ? [] :
    indexes.map((find, i) => ({ item: articles[i], ...find(query) })).filter(group => group.matches.length),
  [articles, indexes, pending, query, searching])
  const count = groups.reduce((sum, group) => sum + group.matches.length, 0)
  const more = groups.some(group => group.more)

  function choose(item: OpenArticle, index: number) {
    if (!jump(item, { query, index })) setChanged(true)
  }
  function keyboard(event: KeyboardEvent) {
    event.stopPropagation()
    if (event.nativeEvent.isComposing || event.altKey) return
    if (event.ctrlKey || event.metaKey) {
      if (event.key.toLowerCase() === "f") {
        event.preventDefault()
        input.current?.select()
      }
      return
    }
    if (event.key === "Enter" && event.target === input.current && groups.length) {
      event.preventDefault()
      choose(groups[0].item, 0)
      return
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return
    const options = Array.from(list.current?.querySelectorAll("button") || [])
    const at = options.indexOf(event.target as HTMLButtonElement)
    if (!options.length || (at < 0 && event.target !== input.current)) return
    event.preventDefault()
    const delta = event.key === "ArrowDown" ? 1 : -1
    const next = at < 0 && delta < 0 ? options.length - 1 : at + delta
    const focus = options[next] ?? input.current
    focus?.focus({ preventScroll: true })
    focus?.scrollIntoView({ block: "nearest" })
  }
  function label(item: OpenArticle) {
    return <>
      <span>{t("tabName", { n: item.tabNumber, name: item.data.domain })}</span>
      {item.data.truncated && <small>{t("localPartial")}</small>}
      <bdi dir="auto">{item.data.title || item.data.domain}</bdi>
    </>
  }

  return <Dialog open onOpenChange={open => { if (!open) dismiss() }}>
    <DialogContent className="reader-local-search" data-testid="reader-local" showCloseButton={false}
      onKeyDown={keyboard} onCloseAutoFocus={e => e.preventDefault()}
      onOpenAutoFocus={e => { e.preventDefault(); input.current?.select() }}>
      <header>
        <DialogTitle>{t("acrossTabs")}</DialogTitle>
        <button type="button" aria-label={t("closeLocal")} onClick={dismiss}><X size={18} /></button>
      </header>
      <label>
        <Search size={18} aria-hidden />
        <input className="no-default-focus-ring" type="text" ref={input} maxLength={160} autoComplete="off" autoCapitalize="off" spellCheck={false}
          value={query} placeholder={t("localQuery")} aria-label={t("acrossTabs")}
          onChange={e => {
            setQuery(e.currentTarget.value)
            setLimits({})
            if (list.current) list.current.scrollTop = 0
          }} />
      </label>
      <div className="reader-local-status" role="status">
        {changed ? t("localChanged") : pending ? <><PensandoBars size={16} />{t("localLoading")}</> :
          !searching ? t("localReady", { count: articles.length }) :
          !count ? t("noMatch") : t("localHits", { count, pages: groups.length })}
        {more && <span>{t("localLimit", { max: MAX_MATCHES })}</span>}
      </div>
      <div ref={list} className="reader-local-list">
        {!searching && articles.map(item => <div key={item.id} className="reader-local-title">{label(item)}</div>)}
        {groups.map(({ item, matches }) => {
          const limit = limits[item.id] ?? BATCH
          return <section key={item.id} data-reader-results={item.id}>
            <h3 className="reader-local-title">{label(item)}</h3>
            {matches.slice(0, limit).map(({ before, match, after }, index) =>
              <button type="button" key={index} data-reader-match={index}
                onClick={() => choose(item, index)}>
                <bdi dir="auto">{before}<mark>{match}</mark>{after}</bdi>
                <CornerDownLeft size={15} aria-hidden />
              </button>)}
            {matches.length > limit && <button type="button" className="reader-local-more"
              onClick={e => {
                const previous = e.currentTarget.previousElementSibling
                setLimits(old => ({ ...old, [item.id]: limit + BATCH }))
                requestAnimationFrame(() => (previous?.nextElementSibling as HTMLElement | null)?.focus())
              }}>{t("localMore")}</button>}
          </section>
        })}
      </div>
      <DialogDescription>{t("localHint")}</DialogDescription>
      {pending && <div key={pending.id} ref={scanner} hidden aria-hidden="true"><ReaderBody data={pending.data} /></div>}
    </DialogContent>
  </Dialog>
}

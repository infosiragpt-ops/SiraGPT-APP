"use client"

import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react"
import { ArrowUpLeft, Bookmark, RefreshCw, Search, X } from "lucide-react"
import { useTranslations } from "next-intl"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { PensandoBars } from "@/components/pensando-bars"
import { browserSourceAddress, type SourceLink } from "@/lib/chat/browser-reader"
import { useSavedLinks } from "@/lib/chat/use-saved-links"
import { sanitizeNavigateUrl } from "@/lib/computer-navigate"
import "./browser-bookmarks.css"

export type BookmarkHandle = { open: () => void }

function eligible(url: string) {
  const checked = sanitizeNavigateUrl(url)
  return checked.ok && checked.url === url && browserSourceAddress(url) === url
}

type CompleteList = (owner: string, links: readonly SourceLink[]) => void

function Links({ owner, query, onSelect, refresh, onCompleteList }: {
  owner: string; query: string; onSelect: (url: string) => void; refresh: () => void
  onCompleteList?: CompleteList
}) {
  const t = useTranslations("reader")
  const list = useSavedLinks(owner)
  useEffect(() => {
    // Neither a truncated response nor the visible subset proves removal.
    if (list && list !== "error" && !list.truncated) onCompleteList?.(owner, list.links)
  }, [owner, list, onCompleteList])
  if (list === null) return <div role="status"><PensandoBars />{t("loadingLinks")}</div>
  if (list === "error") return <div role="alert">
    <p>{t("linksError")}</p>
    <button type="button" onClick={refresh}>{t("retry")}</button>
  </div>
  const filtered = query.trim().toLowerCase()
  const links = list.links.filter(link => eligible(link.url))
  const shown = links.filter(link => link.url.toLowerCase().includes(filtered))
  return <>
    <p role="status">{shown.length ? t("visibleBookmarks", { count: shown.length }) :
      links.length || list.truncated ? t("noMatch") : t("noPublicBookmarks")}</p>
    {list.truncated && <p>{t("recentLinks")}</p>}
    {shown.length > 0 && <ul>
      {shown.map(({ domain, url }) => <li key={url}>
        <button type="button" dir="ltr" data-testid="live-bookmark" onClick={() => onSelect(url)}>
          <span><strong>{domain}</strong><bdi>{url}</bdi></span>
          <ArrowUpLeft aria-hidden />
        </button>
      </li>)}
    </ul>}
  </>
}

// Mount per browser context. Choosing an address only stages it in the local
// bar. It never clicks through to a remote page or fills the chat draft.
export const BrowserBookmarks = forwardRef<BookmarkHandle, {
  owner: string; choose: (url: string) => boolean; focus: (chosen: boolean) => void
  bookmarkVersion?: number; onCompleteList?: CompleteList
}>(function BrowserBookmarks({ owner, choose, focus, bookmarkVersion, onCompleteList }, ref) {
  const t = useTranslations("reader")
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState("")
  const [version, setVersion] = useState(0)
  const selected = useRef(false)
  const input = useRef<HTMLInputElement>(null)
  useImperativeHandle(ref, () => ({ open() {
    setQuery("")
    selected.current = false
    setOpen(true)
  } }), [])
  const refresh = () => {
    setVersion(value => value + 1)
    input.current?.focus()
  }
  return <Dialog open={open} onOpenChange={setOpen}>
    <DialogContent className="browser-bookmarks" data-testid="live-bookmarks" showCloseButton={false}
      overlayClassName="browser-bookmarks-backdrop" onOpenAutoFocus={event => { event.preventDefault(); input.current?.focus() }}
      onCloseAutoFocus={event => { event.preventDefault(); focus(selected.current) }}
      onKeyDown={event => event.stopPropagation()}>
      <div className="bookmark-header">
        <Bookmark aria-hidden />
        <DialogTitle>{t("savedLinks")}</DialogTitle>
        <button type="button" title={t("reloadLinks")} aria-label={t("reloadLinks")} onClick={refresh}><RefreshCw /></button>
        <button type="button" title={t("closeBookmarks")} aria-label={t("closeBookmarks")} onClick={() => setOpen(false)}><X /></button>
      </div>
      <DialogDescription className="bookmark-description">{t("stageBookmark")}</DialogDescription>
      <label>
        <Search aria-hidden />
        <input ref={input} type="search" autoComplete="off" spellCheck={false} maxLength={400}
          aria-label={t("filterLinks")} placeholder={t("filterLinks")} value={query}
          onChange={event => setQuery(event.currentTarget.value)} />
      </label>
      <div className="bookmark-links">
        {open && <Links key={JSON.stringify([version, bookmarkVersion])} owner={owner} query={query} refresh={refresh}
          onCompleteList={onCompleteList} onSelect={url => {
          if (selected.current || !eligible(url) || !choose(url)) return
          selected.current = true
          setOpen(false)
        }} />}
      </div>
    </DialogContent>
  </Dialog>
})

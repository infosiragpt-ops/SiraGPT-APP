"use client"

import { useLayoutEffect, useMemo, useRef, type MouseEvent } from "react"
import ReactMarkdown from "react-markdown"
import { publicLink } from "@/lib/chat/browser-reader"
import type { OpenArticle } from "@/lib/chat/reader-tabs"

type Follow = (event: MouseEvent, url: string) => void

// Passive previews and live articles have the same visible text. No embedded
// resources, scripts, raw HTML or URLs in the search index. Stable Markdown
// nodes keep a selection intact when a different tab finishes loading.
export function ReaderBody({ data, follow }: { data: OpenArticle["data"]; follow?: Follow }) {
  const handler = useRef(follow)
  useLayoutEffect(() => { handler.current = follow }, [follow])
  const interactive = Boolean(follow)
  return useMemo(() => (
    <ReactMarkdown skipHtml allowedElements={["p", "ul", "ol", "li", "h1", "h2", "h3", "h4", "h5", "h6", "strong", "em", "code", "pre", "blockquote", "a", "br", "hr"]}
      components={{ a: ({ href, children }) => {
        const url = interactive && href && publicLink(href, data.url)
        return url ? <button type="button" title={url} onClick={e => handler.current?.(e, url)}
          onAuxClick={e => handler.current?.(e, url)}>{children}</button> : <>{children}</>
      } }}>{data.text}</ReactMarkdown>
  ), [data, interactive])
}

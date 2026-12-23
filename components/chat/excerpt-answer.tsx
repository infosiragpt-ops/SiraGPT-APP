"use client"

import { memo, useMemo, useRef } from "react"
import { useTranslations } from "next-intl"
import ReactMarkdown, { type Components } from "react-markdown"
import remarkGfm from "remark-gfm"
import { ChevronRight } from "lucide-react"
import { parseReadingQuestion } from "@/lib/chat/reader-excerpts"
import { markCitations } from "@/lib/chat/citation-review"
import "./excerpt-answer.css"

const prose = [
  "p", "ol", "ul", "li", "code", "pre", "strong", "em", "del", "blockquote", "br", "hr",
  "h1", "h2", "h3", "h4", "h5", "h6", "table", "thead", "tbody", "tr", "th", "td", "sup", "aside",
]

// An excerpt can contain literal instructions, images, application links or
// code. Render answers as inert prose. No previews, embeds, or remote media.
export const ExcerptAnswer = memo(function ExcerptAnswer({ content, reading, prompt, complete }: {
  content: string
  reading: boolean
  prompt?: string
  complete: boolean
}) {
  const t = useTranslations("readerExcerpts")
  const root = useRef<HTMLDivElement>(null)
  const review = reading && complete
  const components = useMemo<Components>(() => {
    const request = review && prompt ? parseReadingQuestion(prompt) : null
    const items = new Map(request?.excerpts.map(item => [item.id, item]))
    return {
      sup({ node, children }) {
        const id = String(node?.properties.citation ?? "")
        const item = items.get(id)
        if (!item) return <span className={request ? "citation-mismatch" : undefined}>{children}</span>
        return <button className="citation-jump" type="button" aria-label={t("inspect", { id, domain: item.domain })}
          onClick={() => {
            const quote = root.current?.querySelector<HTMLDetailsElement>('[data-excerpt="' + item.id + '"]')
            if (!quote) return
            quote.open = true
            quote.querySelector("summary")?.focus({ preventScroll: true })
            quote.scrollIntoView({ block: "nearest", behavior: "auto" })
          }}>{children}</button>
      },
      aside({ node }) {
        if (!review) return null
        if (!request) return <p className="citation-note">{t("unavailableAnswer")}</p>
        const ids = String(node?.properties.review ?? "").split(" ").filter(Boolean)
        const unknown = ids.filter(id => !items.has(id))
        const bounded = Boolean(node?.properties.bounded)
        return <section className="answer-evidence" aria-label={t("evidence")} data-testid="answer-evidence">
          {!!unknown.length && <p className="citation-mismatch" role="status">
            {t("unknown", { ids: unknown.map(id => "[" + id + "]").join(", ") })}
          </p>}
          {!bounded && !ids.length && <p className="citation-mismatch" role="status">{t("missing")}</p>}
          {bounded && <p className="citation-note">{t("bounded")}</p>}
          {request.excerpts.map(item => <details key={item.id} data-excerpt={item.id}>
            <summary>
              <ChevronRight aria-hidden size={15} />
              <b>[{item.id}]</b><bdi dir="ltr">{item.domain}</bdi>
              <span>{t("passage", { number: item.passage })}</span>
              {item.partial && <span>{t("partial")}</span>}
              {!bounded && !ids.includes(item.id) && <span>{t("unused")}</span>}
            </summary>
            <div dir="auto" className="excerpt-literal">{item.text}</div>
            <p className="citation-note">{t("context")}</p>
          </details>)}
        </section>
      },
    }
  }, [review, prompt, t])
  return <div ref={root} className="excerpt-answer" data-testid="excerpt-answer">
    <ReactMarkdown skipHtml allowedElements={prose} unwrapDisallowed
      remarkPlugins={[remarkGfm]} rehypePlugins={review ? [markCitations] : []} components={components}>
      {content}
    </ReactMarkdown>
  </div>
})

"use client"

import { useTranslations } from "next-intl"
import { CodeFileMark } from "./coding-quick-open"
import type { ReplacementBatch } from "@/lib/agentes-coding/replace-buffers"
import type { SearchHit } from "@/lib/agentes-coding/editor-search"

// Multiple hits can affect a single line. Display its actual final value
// once, including each selected edit, without rendering unrelated lines.
function lines(text: string, rows: ReadonlySet<number>) {
  const out = new Map<number, string>()
  let start = text.startsWith("\uFEFF") ? 1 : 0, n = 1
  for (const end of text.matchAll(/\r\n?|\n/g)) {
    if (rows.has(n)) out.set(n, text.slice(start, end.index))
    if (out.size === rows.size) return out
    n++
    start = end.index + end[0].length
  }
  if (rows.has(n)) out.set(n, text.slice(start))
  return out
}

export function ReplacementPreview({ batch, hits }: { batch: ReplacementBatch; hits: readonly SearchHit[] }) {
  const t = useTranslations("projectReplace")
  return batch.files.map(file => {
    const selected = new Set(hits.filter(hit => hit.path === file.path).map(hit => hit.row))
    const before = lines(file.before, selected), after = lines(file.after, selected)
    return <section key={file.path} className="code-replace-file" data-testid="replace-preview">
      <h3><CodeFileMark path={file.path} /><bdi>{file.path}</bdi>
        {file.before !== file.original && <small>{t("draft")}</small>}</h3>
      {Array.from(before, ([row, body]) => <div className="code-replace-diff" dir="ltr" key={row}>
        <div><span>{row} −</span><code data-testid="replace-before"><span className="sr-only">{t("before")} </span>{body}</code></div>
        <div><span>{row} +</span><code data-testid="replace-after"><span className="sr-only">{t("after")} </span>{after.get(row)}</code></div>
      </div>)}
    </section>
  })
}

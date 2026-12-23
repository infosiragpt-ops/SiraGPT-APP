"use client"

import { useEffect, useId, useMemo, useState, type ReactNode } from "react"
import { useTranslations } from "next-intl"
import { ChevronDown, ChevronLeft, ChevronRight, Download, FileDiff, LockKeyhole } from "lucide-react"
import { downloadBlob } from "@/lib/utils"
import { downloadDrafts, draftSources, reviewDraft, type DraftReview, type FilePatch } from "@/lib/agentes-coding/draft-patch"
import type { ReplaceWorkspace } from "@/lib/agentes-coding/replace-buffers"
import "./coding-draft-changes.css"

const PAGE = 120
const COLUMN_LIMIT = 600

export function PatchLines({ file, full = false }: { file: FilePatch; full?: boolean }) {
  const t = useTranslations("draftPatch")
  const [page, setPage] = useState(0)
  const lines = useMemo(() => file.text.split("\n").slice(3, -1), [file.text])
  const max = Math.ceil(lines.length / PAGE)
  const entries = lines.slice(page * PAGE, (page + 1) * PAGE)
  return <div className="draft-review-lines">
    <details>
      <summary>{t("original")} · {file.revision.slice(0, 12)}</summary>
      <code>{file.revision}</code>
    </details>
    {max > 1 && <div className="draft-review-pages">
      <button type="button" aria-label={t("previous")} disabled={!page} onClick={() => setPage(page - 1)}>
        <ChevronLeft aria-hidden />
      </button>
      <span role="status">{t("page", { n: page + 1, max })}</span>
      <button type="button" aria-label={t("next")} disabled={page + 1 === max} onClick={() => setPage(page + 1)}>
        <ChevronRight aria-hidden />
      </button>
    </div>}
    {!full && entries.some(line => line.length > COLUMN_LIMIT) && <p>{t("truncated")}</p>}
    <pre key={page} tabIndex={0} aria-label={t("review", { path: file.path })} dir="ltr">
      {entries.map((line, i) => {
        const value = full || line.length <= COLUMN_LIMIT ? line : line.slice(0, COLUMN_LIMIT) + "…"
        return <span key={i} data-mark={line[0]}>{line.startsWith("\\") ? "↵ " + t("eof") : value + "\n"}</span>
      })}
    </pre>
  </div>
}

function PatchList({ items, busy, onOpen }: {
  items: DraftReview[]
  busy: boolean
  onOpen: (path: string) => void
}) {
  const t = useTranslations("draftPatch")
  const id = useId()
  const [excluded, setExcluded] = useState<string[]>([])
  const [expanded, setExpanded] = useState(() => items.find(item => "text" in item)?.path)
  const [failed, setFailed] = useState(false)
  const selected = items.filter((item): item is FilePatch => "text" in item && !excluded.includes(item.path))

  function download() {
    if (busy || !selected.length) return
    setFailed(false)
    try {
      downloadBlob(new Blob([downloadDrafts(selected)], { type: "text/x-patch;charset=utf-8" }), "sira-drafts.patch")
    } catch { setFailed(true) }
  }

  return <>
    <div className="draft-review-main">
      <h3><FileDiff aria-hidden />{t("title")}</h3>
      <p>{t("intro")}</p>
      {items.map((item, i) => {
        const { path } = item
        if ("issue" in item) return <section className="draft-review-file" data-testid="draft-blocked" key={path}>
          <div className="draft-review-blocked"><LockKeyhole aria-hidden /><bdi>{path}</bdi></div>
          <p>{t(item.issue)}</p>
          {item.issue === "unverified" && <button type="button" className="draft-review-open"
            disabled={busy} onClick={() => onOpen(path)}>{t("open")}</button>}
        </section>
        const open = expanded === path
        return <section className="draft-review-file" data-testid="draft-patch-file" key={path}>
          <div className="draft-review-bar">
            <label>
              <input type="checkbox" checked={!excluded.includes(path)} aria-label={t("file", { path })}
                onChange={e => setExcluded(e.target.checked ? excluded.filter(name => name !== path) : [...excluded, path])} />
            </label>
            <button type="button" data-testid="draft-show" aria-expanded={open} aria-label={t("review", { path })}
              aria-controls={open ? id + "-" + i : undefined} onClick={() => setExpanded(open ? undefined : path)}>
              <ChevronDown aria-hidden />
              <bdi title={path}>{path}</bdi>
              <span className="draft-count-add">+{item.added}</span>
              <span className="draft-count-remove">−{item.removed}</span>
            </button>
          </div>
          {open && <div id={id + "-" + i}>
            <PatchLines file={item} />
            <button className="draft-review-open" type="button" disabled={busy} onClick={() => onOpen(path)}>{t("open")}</button>
          </div>}
        </section>
      })}
    </div>
    {failed && <p role="alert">{t("failed")}</p>}
    <div className="draft-review-footer">
      <span role="status">{t("selected", { count: selected.length })}</span>
      <button type="button" data-testid="draft-download" disabled={busy || !selected.length} onClick={download}>
        <Download aria-hidden />{t("download")}
      </button>
    </div>
  </>
}

type Props = {
  workspace?: ReplaceWorkspace
  scope: string
  count: number
  busy: boolean
  onOpen: (path: string) => void
  children: ReactNode
}

export function CodingDraftChanges({ workspace, scope, count, busy, onOpen, children }: Props) {
  const t = useTranslations("draftPatch")
  const [view, setView] = useState<"initial" | "local" | "project">("initial")
  const local = view !== "project"
  const files = useMemo(() => draftSources(scope, workspace), [scope, workspace])
  const [review, setReview] = useState<{ sources: typeof files; items: DraftReview[] }>()
  useEffect(() => {
    let live = true
    if (files.length && files.length === count) {
      Promise.all(files.map(reviewDraft)).then(
        items => { if (live) setReview({ sources: files, items }) },
        () => { if (live) setReview({ sources: files, items: [] }) },
      )
    }
    return () => { live = false }
  }, [files, count])

  const items = review?.sources === files ? review.items : undefined
  return <div className="draft-review" data-testid="draft-review">
    <div role="group" aria-label={t("source")} className="draft-review-toggle">
      <button type="button" aria-pressed={local} onClick={() => { if (!local) setView("local") }}>{t("local", { count })}</button>
      <button type="button" aria-pressed={!local} onClick={() => setView("project")}>{t("saved")}</button>
      {local && <span><LockKeyhole aria-hidden />{t("private")}</span>}
    </div>
    <div hidden={!local} className="draft-review-body">
      {files.length !== count || items?.length === 0
        ? <p role="alert">{t("unavailable")}</p>
        : !items ? <p role="status">{t("checking")}</p>
        : <PatchList items={items} busy={busy} onOpen={onOpen} />}
    </div>
    {view !== "initial" && <div hidden={local} className="draft-review-body">
      <p>{t("only")}</p>
      <div className="min-h-0 flex-1">{children}</div>
    </div>}
  </div>
}

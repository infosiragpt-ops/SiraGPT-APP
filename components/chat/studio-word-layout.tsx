"use client"

import { useId, useMemo, useState } from "react"
import { useLocale, useTranslations } from "next-intl"
import { ChevronDown, CornerDownRight, ListTree, Pilcrow, RotateCcw, TriangleAlert } from "lucide-react"
import type { TextBlock, WordContentsState, WordLayout } from "@/lib/documents/model"
import { effectiveText, type Review } from "@/lib/documents/history"
import {
  AFTER_POINTS, ALIGNMENTS, LEVELS, LINE_HEIGHTS, changeWordLayout, wordOutline, type Section,
} from "@/lib/documents/word-outline"
import { StudioContents } from "./studio-contents"
import { StudioWordTable } from "./studio-word-table"
import { StudioWordImage } from "./studio-word-image"
import "./studio-word-layout.css"

type Props = {
  contents?: WordContentsState
  index: number
  blocks: readonly TextBlock[]
  review: Review
  onChange: (review: Review) => void
  onSelect: (index: number) => void
  onError: (error: unknown) => void
}

function Outline({ blocks, index, rows, onSelect }: Pick<Props, "blocks" | "index" | "onSelect"> & { rows: Section[] }) {
  const t = useTranslations("studio")
  const [limit, setLimit] = useState(60)
  const skips = rows.filter(r => r.skipped).length
  if (!rows.length) return <p className="studio-caption">{t("wordEmptyOutline")}</p>
  return <>
    <p className="studio-caption">{t("wordOutlineTip")}</p>
    {skips > 0 && <p className="layout-warn"><TriangleAlert />{t("wordSkippedLevels", { count: skips })}</p>}
    <nav aria-label={t("wordOutline")} className="layout-sections" data-testid="word-sections">
      {rows.slice(0, limit).map(row => {
        const name = row.text.slice(0, 160) || t("empty")
        const pos = blocks[row.index].location
        return <button key={row.index} type="button" data-heading-index={row.index}
          aria-current={row.index === index ? "location" : undefined} aria-label={t("wordJump", { n: pos, name })}
          style={{ paddingInlineStart: Math.min(4, row.level - 1) * .68 + .45 + "rem" }}
          onClick={() => onSelect(row.index)}>
          <span>{row.level}</span>
          <bdi dir="auto">{name}</bdi>
          {row.skipped && <TriangleAlert aria-label={t("wordSkip")} className="layout-warn" />}
          <small>¶ {pos}</small>
        </button>
      })}
      {limit < rows.length && <button type="button" onClick={() => setLimit(n => n + 60)}>
        <ChevronDown />{t("more")}
      </button>}
    </nav>
  </>
}

function boolValue(value: string) { return value ? value === "yes" : undefined }
function asNumber(value: string) { return value === "" ? undefined : Number(value) }

const names = { left: "wordLeft", right: "wordRight", center: "wordCenter", both: "wordBoth" } as const
const flags = { pageBreak: "wordPage", keepNext: "wordKeepNext" } as const

export function StudioWordLayout({ contents, index, blocks, review, onChange, onSelect, onError }: Props) {
  const t = useTranslations("studio")
  const locale = useLocale()
  const id = useId()
  const [view, setView] = useState<"paragraph" | "outline" | null>(null)
  const outline = useMemo(() => wordOutline(blocks, review), [blocks, review])
  const item = blocks[index]
  const data = item.wordParagraph
  const edited = review.design.wordLayout?.get(index)
  const canEdit = data?.editable && !review.design.wordReview?.has(index)
  const indexed = review.design.wordContents === undefined ? contents?.current : review.design.wordContents
  if (!canEdit && !outline.length && !indexed && !contents?.current) return null
  const text = effectiveText(item, index, review)
  const level = edited?.level ?? data?.level ?? 0
  const caption = (n: number) => n ? t("wordRole", { n }) : t("wordBase")
  const settings = !!canEdit && view === "paragraph"
  const visible = view === "outline" || settings
  function patch(changes: WordLayout | null) {
    try { onChange(changeWordLayout(review, blocks, index, changes)) }
    catch (error) { onError(error) }
  }
  return <section className="studio-layout" data-testid="word-layout">
    <div className="layout-bar">
      {canEdit && <button type="button" aria-expanded={settings} aria-controls={id} aria-label={t("wordLayout")}
        title={t("wordLayout")} data-testid="word-layout-toggle" onClick={() => setView(settings ? null : "paragraph")}>
        <Pilcrow />{level ? caption(level) : t("wordGoal")}<ChevronDown />
      </button>}
      <button type="button" aria-expanded={view === "outline"} aria-controls={id} data-testid="word-outline-toggle"
        onClick={() => setView(view === "outline" ? null : "outline")}>
        <ListTree />{t("wordOutline")}<span>{outline.length}</span>{indexed && <span aria-label={t("tocReady")}>✓</span>}
      </button>
      {canEdit && <StudioWordTable key={index} index={index} blocks={blocks} review={review} onChange={onChange} />}
      {canEdit && item.wordImageArea && <StudioWordImage key={"photo-" + index} index={index} blocks={blocks}
        review={review} onChange={onChange} />}
      {edited && <button type="button" onClick={() => patch(null)}
        aria-label={t("wordLayoutReset")} title={t("wordLayoutReset")}><RotateCcw /></button>}
    </div>
    <div hidden={!visible} className="layout-box" id={id}>
      {view === "outline" && (contents
        ? <StudioContents source={contents} blocks={blocks} review={review} onChange={onChange} onError={onError} />
        : <p className="studio-caption">{t("tocUnsupported")}</p>)}
      {view === "outline" && <Outline blocks={blocks} index={index} rows={outline}
        onSelect={i => { setView(null); onSelect(i) }} />}
      {settings && data && <>
        <div className="layout-grid">
          <label>{t("wordLevel")}
            <select value={edited?.level ?? ""} data-testid="word-level"
              onChange={e => patch({ level: asNumber(e.target.value) })}>
              <option value="">{t("wordCurrent", { level: caption(data.level) })}</option>
              {LEVELS.map(n => <option key={n} value={n}>{caption(n)}</option>)}
            </select>
          </label>
          <label>{t("wordAlignment")}
            <select data-testid="word-align" value={edited?.align || ""}
              onChange={e => patch({ align: e.target.value as WordLayout["align"] || undefined })}>
              <option value="">{t("wordKeep")}</option>
              {ALIGNMENTS.map(a => <option key={a} value={a}>{t(names[a])}</option>)}
            </select>
          </label>
          <label>{t("wordLine")}
            <select value={edited?.line ?? ""} onChange={e => patch({ line: asNumber(e.target.value) })}>
              <option value="">{t("wordKeep")}</option>
              {LINE_HEIGHTS.map(n => <option key={n} value={n}>{(n / 240).toLocaleString(locale)} ×</option>)}
            </select>
          </label>
          <label>{t("wordSpace")}
            <select value={edited?.after ?? ""} onChange={e => patch({ after: asNumber(e.target.value) })}>
              <option value="">{t("wordKeep")}</option>
              {AFTER_POINTS.map(n => <option key={n} value={n}>{n} pt</option>)}
            </select>
          </label>
          {(["pageBreak", "keepNext"] as const).map(key =>
            <label key={key}>{t(flags[key])}
              <select value={edited?.[key] === undefined ? "" : edited[key] ? "yes" : "no"}
                onChange={e => patch({ [key]: boolValue(e.target.value) })}>
                <option value="">{t("wordKeep")}</option>
                <option value="yes">{t("wordYes")}</option>
                <option value="no">{t("wordNo")}</option>
              </select>
            </label>)}
        </div>
        {edited && <>
          <div className="layout-sample">
            <small>{t("wordLayoutPreview")}</small>
            <p dir="auto" style={{
              fontSize: (level ? Math.max(1.04, 1.62 - level * .13) : 1) + "rem",
              fontWeight: level ? 600 : 400,
              lineHeight: edited.line ? edited.line / 240 * 1.2 : undefined,
              textAlign: edited.align === "both" ? "justify" : edited.align,
              paddingBottom: (edited.after || 0) + "pt",
            }}>{text.split("\n", 1)[0].slice(0, 260) || t("empty")}</p>
          </div>
          {Boolean(edited.level) && <p className="studio-caption" role="status">
            {t(data.nativeLevels.includes(level) ? "wordNative" : "wordDirect")}
          </p>}
          {text.includes("\n") && <p className="studio-caption"><CornerDownRight />{t("wordMergeTip")}</p>}
        </>}
      </>}
    </div>
  </section>
}

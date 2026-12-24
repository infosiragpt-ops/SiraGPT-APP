"use client"

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from "react"
import { useLocale, useTranslations } from "next-intl"
import dynamic from "next/dynamic"
import { ChartScatter, Tags } from "lucide-react"
import {
  ArrowDown, ArrowUpRight, Check, ClipboardList, Download, FileCode2, FileDiff, FileSpreadsheet, FileStack, FileText, FileUp,
  Grid3X3, History, ImagePlus, LayoutList, Link2, ListChecks, LockKeyhole, Mails, Sheet, MessageSquareText, Paperclip, Presentation, Redo2, Replace, RotateCcw, Search, Undo2, X,
} from "lucide-react"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { PensandoBars } from "@/components/pensando-bars"
import { DocumentProblem, MAX_CELL_CHARS, MAX_CHARS, OPEN_EXTENSIONS, FORMAT_GROUPS, type EditableCopy, type TextBlock, type WordFootnote, type WordNote, type WriteFormat } from "@/lib/documents/model"
import type { AnswerSource } from "@/lib/chat/answer-source"
import { answerDeck, answerRows, answerTables, sourceAppendix } from "@/lib/documents/answer"
import { plotChanged, previewPlot, slidePlotFields } from "@/lib/documents/slide-plot-data"
import { chartData } from "@/lib/documents/chart"
import { hasEmptyComment } from "@/lib/documents/comments"
import { StudioComments, commentId } from "./studio-comments"
import { FootnoteEditor, FootnoteIndex, FootnoteRows, type FootnoteEdit } from "./studio-footnotes"
import { StudioBibliography } from "./studio-bibliography"
import { changeComment, deleteSlideReview, designReview, duplicateSlideReview, insertShapeReview, editReview, effectiveText, freshReview, hasReviewChanges, replaceMatches, resetBlock, revision, toggleEmphasis, wordDecision, type Review } from "@/lib/documents/history"
import { revisionText, unresolvedGroups } from "@/lib/documents/review-text"
import { planReplacements, chosenReplacements, replaceOccurrence, type ReplacementPlan } from "@/lib/documents/replacements"
import { StudioReplacements } from "./studio-replacements"
import { StudioRevisions } from "./studio-revisions"
import { captureAuthSession, isAuthSessionCurrent } from "@/lib/authenticated-fetch"
import { convertAttachment, legacyTarget, originalFile, type OriginalSource } from "@/lib/documents/original"
import type { ReaderCitations, ReadingDraft } from "@/lib/documents/reader-report"
import { createDocument, openDocument, resultFile, downloadCopy } from "@/lib/documents/studio"
import { example, templates, type Template } from "@/lib/documents/templates"
import { parseRows, slideOutline } from "@/lib/documents/structured-text"
import { contentsLines } from "@/lib/documents/word-outline"
import { StudioWordLayout } from "./studio-word-layout"
import { StudioEmphasis } from "./studio-emphasis"
import { locationOf, positionsOf, slideSelection, selectedOffset } from "@/lib/documents/slide-order"
import { hasPresenterContent } from "@/lib/documents/presenter"
import { StudioTransfer } from "./studio-transfer"
import { StudioSpeaker } from "./studio-speaker"
import { StudioSlidePosition } from "./studio-slide-position"
import { StudioSlideCharts } from "./studio-slide-chart"
import { StudioSlides } from "./studio-slides"
import { StudioSlideInsert } from "./studio-slide-insert"
import { StudioSlidePhoto } from "./studio-slide-photo"
import { photoReview, type SlidePhotoChange } from "@/lib/documents/slide-photo"
import type { SlideItem } from "@/lib/documents/slide-item"
import { orderedPages } from "@/lib/documents/pdf-layout"
import { StudioNotebook } from "./studio-notebook"
import { AtlasContext } from "./studio-atlassian"
import { checkFormDraft, newFormItem, type PdfFormDraft } from "@/lib/documents/pdf-form-draft"
import { StudioPdfForm } from "./studio-pdf-form"
import { StudioChoice } from "./studio-choice"
import { StudioPdf } from "./studio-pdf"
import type { PdfFindProps, PdfFindHandle } from "./studio-pdf-find"
import { rowsDocument } from "@/lib/documents/sheet-rows"
import { sheetReviewCells } from "@/lib/documents/sheet-range"
import { listDocument } from "@/lib/documents/workbook-list"
import { reference } from "@/lib/documents/sheet"
import { markdownBlocks } from "@/lib/documents/markdown-table"
import { StudioSheet } from "./studio-sheet"
import { SavChoice, SavDescription, SavDictionary } from "./studio-sav"
import { StudioWorkbook } from "./studio-workbook"
import { MAX_SHEETS, createWorkbook, singleDraft, type SheetDraft } from "@/lib/documents/workbook-draft"
import "./document-studio.css"
import { StudioAddSheet } from "./studio-add-sheet"
import { StudioPivot } from "./studio-pivot"
import { StudioPdfMerge } from "./studio-pdf-merge"
import { StudioOfficePicture, type CopyFocus } from "./studio-office-picture"
import { StudioWordMerge } from "./studio-word-merge"
import { StudioTextVersions, type TextSession } from "./studio-text-versions"
import { textHistory, type TextHistory, type TextVersion } from "@/lib/documents/text-versions"

type Mode = "new" | "edit"
type Operation = "reading" | "creating" | "sending" | "duplicating" | "inserting" | "removingSlide"
type SlideChange = SlideItem | SlidePhotoChange | "duplicate" | "delete"
type Props = {
  start: Mode
  answer?: AnswerSource
  onClose: () => void
  onAttach: (file: File) => Promise<boolean>
}

const StudioWordCategories = dynamic(() => import("./studio-word-categories"), { ssr: false })
const StudioReviewWorkbook = dynamic(() => import("./studio-review-workbook"), { ssr: false })
const StudioSavStudy = dynamic(() => import("./studio-sav-study"), { ssr: false })

const icons = { tplReport: FileText, tplSlides: Presentation, tplBudget: FileSpreadsheet, tplJira: LayoutList,
  tplConfluence: FileCode2, tplAtlas: FileText, tplSps: FileCode2, tplQda: ClipboardList, tplNotebook: FileCode2, tplBook: FileText }
const formats: Partial<Record<WriteFormat, string>> = {
  epub: "EPUB", ipynb: "Jupyter", docx: "Word", xlsx: "Excel", pptx: "PowerPoint", pdf: "PDF",
  odt: "Writer", ods: "Calc", odp: "Impress",
  markdown: "Markdown", bib: "BibTeX", vtt: "WebVTT", srt: "SubRip", rst: "reStructuredText",
  js: "JavaScript", jsx: "React JSX", ts: "TypeScript", tsx: "React TSX", py: "Python", java: "Java",
  cpp: "C++", cs: "C#", rb: "Ruby", rs: "Rust", go: "Go",
  md: "Markdown", sps: "SPSS Syntax", qdc: "REFI-QDA", tex: "LaTeX",
}
const errorKey = (error: unknown) => error instanceof DocumentProblem
  ? "error" + error.code[0].toUpperCase() + error.code.slice(1)
  : "errorInvalid"

const sourceFormats = new Set<string>([
  ...FORMAT_GROUPS.flatMap<WriteFormat>(group => ["formatCode", "formatWeb", "formatData"].includes(group.label) ? group.formats : []),
  "tex", "bib",
].filter(ext => ext !== "csv" && ext !== "tsv"))
function hint(format: WriteFormat) {
  if (format === "epub") return "hintEpub"
  if (format === "ipynb") return "hintNotebook"
  if (sourceFormats.has(format)) return "hintSource"
  if (format === "docx") return "hintDoc"
  if (format === "pdf") return "hintPdf"
  if (format === "odt") return "hintOdt"
  if (format === "rtf") return "hintRtf"
  if (format === "pptx" || format === "odp") return "hintSlides"
  if (["xlsx", "ods", "csv", "tsv"].includes(format)) return "hintSheet"
  return "hintText"
}

function TablePreview({ rows, columns }: { rows: string[][]; columns?: { right: boolean }[] }) {
  const t = useTranslations("studio")
  return (
    <div className="studio-slide-grid" data-testid={columns ? "slide-table" : "word-table"} role="region" aria-label={t("nativeTable")} tabIndex={0}>
      <table>
        <caption><span><Grid3X3 aria-hidden />{t("nativeTable")}</span></caption>
        <thead><tr>{rows[0].map((value, x) =>
          <th key={x} scope="col" data-numeric={columns?.[x].right}>{value}</th>)}</tr></thead>
        <tbody>{rows.slice(1).map((row, y) => <tr key={y}>
          {row.map((value, x) => <td key={x} data-numeric={columns?.[x].right}>{value}</td>)}
        </tr>)}</tbody>
      </table>
    </div>
  )
}

function WordPreview({ input }: { input: string }) {
  const t = useTranslations("studio")
  const content = []
  let remaining = 2400
  let truncated = false
  for (const block of markdownBlocks(input)) {
    if (content.length >= 500 || !remaining) { truncated = true; break }
    if (block.kind === "table") {
      const width = Math.min(24, block.rows[0].length)
      const length = Math.min(100, Math.floor(remaining / width))
      if (!length) { truncated = true; break }
      const rows = block.rows.slice(0, length).map(row => row.slice(0, width))
      if (rows.length < block.rows.length || width < block.rows[0].length) truncated = true
      remaining -= rows.length * width
      content.push(<TablePreview key={content.length} rows={rows} />)
    } else {
      const line = block.text
      content.push(block.kind === "line" && /^#{1,6}\s+/.test(line)
        ? <h3 key={content.length} data-level={line.search(/\s/)}>{line.replace(/^#+\s+/, "")}</h3>
        : <p key={content.length}>{line || "\u00a0"}</p>)
    }
  }
  return <>{content}{truncated && <p>{t("previewLimit")}</p>}</>
}

// A content review, not an embedded web view. Even an HTML, XML or code file
// stays inert: no raw HTML insertion, script evaluation or network resources.
function ContentPreview({ input, format }: { input: string; format: WriteFormat }) {
  const t = useTranslations("studio")
  let preview
  try {
    if (format === "docx") preview = <WordPreview input={input} />
    else if (hint(format) === "hintSheet") {
      const rows = parseRows(input)
      preview = <>
        <table><tbody>{rows.slice(0, 100).map((row, y) => <tr key={y}>
          {row.slice(0, 24).map((cell, x) => y === 0 ? <th scope="col" key={x}>{cell}</th> : <td key={x}>{cell}</td>)}
        </tr>)}</tbody></table>
        {(rows.length > 100 || rows.some(row => row.length > 24)) && <p>{t("previewLimit")}</p>}
      </>
    } else if (hint(format) === "hintSlides") {
      const points = (lines: string[]) => lines.length > 0 && <ul>{lines.map((line, j) => <li key={j}>{line}</li>)}</ul>
      preview = slideOutline(input).map((slide, i) => <section key={i}>
        <h3>{slide.title}</h3>
        {slide.table ? <>
          {points(slide.lines.slice(0, slide.table.at))}
          <TablePreview rows={slide.table.rows} columns={slide.table.columns} />
          {points(slide.lines.slice(slide.table.at + slide.table.rows.length + 1))}
        </> : points(slide.lines)}
        {slide.notes && <details className="studio-speaker-preview">
          <summary>{t("speakerTitle")}</summary><p dir="auto">{slide.notes}</p>
        </details>}
      </section>)
    } else if (sourceFormats.has(format)) {
      const sample = input.slice(0, 64000)
      const lines = sample.split("\n", 501)
      preview = <>
        <ol className="studio-source-lines" dir="ltr" data-testid="studio-source-lines">
          {lines.slice(0, 500).map((line, i) => <li key={i}>{line || "\u00a0"}</li>)}
        </ol>
        {(lines.length > 500 || sample.length < input.length) && <p>{t("previewLimit")}</p>}
      </>
    } else {
      const lines = input.split("\n", 501)
      preview = <>
        {lines.slice(0, 500).map((line, i) => /^#{1,3} /.test(line) && ["odt", "epub", "pdf", "md", "markdown"].includes(format)
          ? <h3 key={i}>{line.replace(/^#+ /, "")}</h3>
          : <p key={i}>{line || "\u00a0"}</p>)}
        {lines.length > 500 && <p>{t("previewLimit")}</p>}
      </>
    }
  } catch (cause) { preview = <p role="alert">{t(errorKey(cause))}</p> }
  return <div className="studio-preview" data-testid="document-preview-content">{preview}</div>
}

function reviewLocation(format: string, item: TextBlock, positions?: readonly number[]) {
  if (format === "docx" && item.cell) return item.cell.sheet + " · " + reference(item.cell)
  return locationOf(item, positions)
}

type CopyDialog =
  | { kind: "merge"; files: readonly File[] }
  | { kind: "pivot"; sheet: string; range: string }
  | { kind: "recalculate"; file: File; review: Review }
  | { kind: "sheet" | "picture" | "wordMerge" | "textVersions" | "categories" }
  | { kind: "savStudy" | "reviewBook" }

function ReviewPanel({ findRef, initialFocus, onPivot, onRefresh, doc: original, review, onChange, onFailure, formulaOpen, setFormulaOpen, originalSlides, onSlideChange, readerCitation }: {
  initialFocus?: CopyFocus
  readerCitation?: string | ReaderCitations
  onPivot?: (sheet: string, range: string) => void
  onRefresh?: () => void
  findRef: PdfFindProps["findRef"]
  originalSlides?: number
  onSlideChange?: (source: number, item: SlideChange) => Promise<{ deck: EditableCopy; selected: number } | null>
  formulaOpen: boolean
  setFormulaOpen: (open: boolean) => void
  doc: EditableCopy
  review: Review
  onChange: (state: Review) => void
  onFailure: (key: string) => void
}) {
  const t = useTranslations("studio")
  const menu = useTranslations("sheetList")
  const cite = useTranslations("readerCitation")
  const doc = useMemo(() => listDocument(rowsDocument(original, review.design.sheetRows), review.design.lists),
    [original, review.design.sheetRows, review.design.lists])
  const [selection, setSelection] = useState(() => slideSelection(doc.blocks, initialFocus?.index ?? 0))
  const setIndex = (id: number) => setSelection(slideSelection(doc.blocks, id))
  const index = selectedOffset(doc.blocks, doc.slides, selection)
  const [query, setQuery] = useState("")
  const [replace, setReplace] = useState("")
  const [changedOnly, setChangedOnly] = useState(false)
  const [batch, setBatch] = useState<{ review: Review; plan: ReplacementPlan; filtered: boolean } | null>(null)
  const batchTrigger = useRef<HTMLButtonElement>(null)
  const [citation, setCitation] = useState<FootnoteEdit>()
  const [showSheet, setShowSheet] = useState(true)
  const [max, setMax] = useState(100)
  const editor = useRef<HTMLTextAreaElement>(null)
  const footnoteFocus = useRef<{ target: typeof selection; note: WordFootnote } | null>(null)
  const matchFocus = useRef<{
    target: typeof selection
    text: string
    start: number
    end: number
    query: string
  } | null>(null)
  const filter = useRef<HTMLInputElement>(null)
  const results = useRef<HTMLDivElement>(null)
  const position = useRef(0)
  const frame = useRef<number | null>(null)
  useEffect(() => () => { if (frame.current !== null) window.cancelAnimationFrame(frame.current) }, [])
  const block = doc.blocks[index]
  const sheet = Boolean(showSheet && block.cell)
  const value = effectiveText(block, index, review)
  const decisions = review.design.wordReview
  const action = decisions?.get(index)
  const change = useTranslations("wordChange")
  const [focusGroup, setFocusGroup] = useState<{ index: number; group: number }>()
  const selectedGroup = focusGroup?.index === index ? focusGroup.group : 0
  const pending = useMemo(() => doc.format === "docx" ?
    doc.blocks.flatMap((item, index) => unresolvedGroups(item, decisions?.get(index)).map(group => ({ index, group }))) : [],
  [doc, decisions])
  const positions = useMemo(() => positionsOf(review.design.slideOrder), [review.design.slideOrder])
  const speakerNotebook = doc.format === "pptx" && readerCitation && typeof readerCitation !== "string" &&
    block.slide !== undefined && block.speaker !== undefined && doc.slides?.[block.slide] === block.speaker &&
    doc.speakerNotes?.has(block.speaker)
    ? { page: (positions?.[block.slide] ?? block.slide) + 1, citations: readerCitation } : undefined
  const pages = useMemo(() => {
    if (!doc.pdf) return
    const ordered = orderedPages(doc.pdf, review.design.pdfLayout)
    return new Map(ordered.map((entry, slot) => [entry.page, { ...entry, slot }]))
  }, [doc, review.design.pdfLayout])
  const currentPage = block.page !== undefined ? pages?.get(block.page) : undefined
  const label = (i: number) => {
    const item = doc.blocks[i]
    const page = item.page !== undefined ? pages?.get(item.page) : undefined
    if (page) return page.omit ? t("pdfOmitted") : t("pdfPageTitle", { n: page.position! })
    if (doc.atlas) {
      const part = doc.atlas.parts[i]
      const heading = part.section === "title" || part.section === "summary"
      return heading ? t("atlasSection." + part.section) :
        t("atlasRole." + part.role) + " " + item.location.split("/")[1]
    }
    if (doc.format === "epub") return i === 0 ? t("epubTitle") : t("epubLocation", { position: item.location })
    if (doc.format === "docx" && item.cell) return t("tableName") + " " + reviewLocation(doc.format, item, positions)
    return t(review.design.formulaCells?.has(i) ? "formula" : item.kind) + " " + reviewLocation(doc.format, item, positions)
  }
  const notes = review.design.comments
  const footnotes = review.design.footnotes
  const linked = footnotes?.get(index) ?? block.originalFootnotes
  const layouts = review.design.wordLayout
  const inserts = review.design.wordTables
  const wordImages = review.design.wordImages
  const boxes = review.design.slideBoxes
  const { lists, conditions, viewEdits, numberFormats } = review.design
  const rangeChanges = useMemo(() => sheetReviewCells(doc, { lists, conditions, viewEdits }), [doc, lists, conditions, viewEdits])
  const changed = useMemo(() => {
    const ids = new Set([...review.value.keys(), ...review.design.marks.keys(), ...(numberFormats?.keys() ?? []), ...(notes?.keys() ?? []), ...(footnotes?.keys() ?? []),
      ...(decisions?.keys() ?? []), ...(layouts?.keys() ?? []), ...(inserts?.keys() ?? []), ...(wordImages?.keys() ?? [])])
    for (let i = original.blocks.length; i < doc.blocks.length; i++) ids.add(i)
    if (boxes?.size) doc.blocks.forEach(({ frame }, i) => {
      if (frame && boxes.has(frame.anchor)) ids.add(i)
    })
    return ids
  }, [review.value, review.design.marks, notes, footnotes, decisions, layouts, inserts, wordImages, doc.blocks, boxes, numberFormats, original.blocks.length])
  const incomplete = notes && Array.from(notes).find(([, list]) => list.some(note => !note.text.trim()))
  const affected = useMemo(() => {
    if (pages) {
      const all = new Set(changed)
      const marked = new Set(review.design.pdfHighlights?.map(mark => mark.page))
      doc.blocks.forEach(({ page }, i) => {
        if (page === undefined) return
        const entry = pages.get(page)
        if (entry && (marked.has(page) || entry.position !== page + 1 || entry.turns || entry.omit)) all.add(i)
      })
      return all
    }
    const all = new Set(changed)
    for (const i of rangeChanges) all.add(i)
    for (const id of review.design.speakerNotes?.keys() ?? []) all.add(id)
    for (const id of review.design.insertedShapes ?? []) all.add(id)
    if (originalSlides !== undefined && doc.slides) for (const first of doc.slides.slice(originalSlides)) all.add(first)
    if (!doc.slides || !positions) return all
    doc.slides.forEach((first, i) => { if (positions[i] !== i) all.add(first) })
    return all
  }, [changed, rangeChanges, positions, doc, pages, review.design.pdfHighlights, review.design.speakerNotes, review.design.insertedShapes, originalSlides])
  const matching = useMemo(() => {
    const q = query.trim().toLowerCase()
    const matches = doc.blocks.flatMap((item, i) => {
      if (changedOnly && !affected.has(i)) return []
      const page = item.page !== undefined ? pages?.get(item.page) : undefined
      if (!q || reviewLocation(doc.format, item, positions).toLowerCase().includes(q) || String(page?.position ?? "").includes(q)
        || (review.value.get(i) ?? item.text).toLowerCase().includes(q)
        || (item.revision && revisionText(item.revision, "reject").toLowerCase().includes(q))) return [i]
      return []
    })
    if (positions) matches.sort((a, b) => positions[doc.blocks[a].slide!] - positions[doc.blocks[b].slide!])
    if (pages) {
      const slot = (i: number) => doc.blocks[i].page === undefined ? i : doc.blocks.length + pages.get(doc.blocks[i].page!)!.slot
      matches.sort((a, b) => slot(a) - slot(b))
    }
    return matches
  }, [changedOnly, doc, query, review.value, affected, positions, pages])

  const shown = matching.slice(0, max)
  // Direct jumps from the sheet, slide list or a pending change can land
  // beyond the first 100 items. Render that row without mounting the rest.
  if (matching.length > max && !shown.includes(index) && matching.includes(index)) shown.push(index)
  useEffect(() => {
    const list = results.current
    const current = list?.querySelector("[data-block-index][aria-pressed=true]")
    if (!current || !list) return
    const item = current.getBoundingClientRect()
    const viewport = list.getBoundingClientRect()
    // Only move the results strip. scrollIntoView can also move the whole
    // dialog away from the editor or review actions on a small screen.
    if (item.right > viewport.right) list.scrollLeft += item.right - viewport.right
    else if (item.left < viewport.left) list.scrollLeft += item.left - viewport.left
    if (item.bottom > viewport.bottom) list.scrollTop += item.bottom - viewport.bottom
    else if (item.top < viewport.top) list.scrollTop += item.top - viewport.top
  }, [index, max, query, changedOnly])

  function edit(text: string, typing = true) {
    try { onChange(editReview(review, doc.blocks, new Map([[index, text]]), typing ? Date.now() : undefined)) }
    catch (error) { onFailure(errorKey(error)); return false }
    return true
  }
  function updateNote(note: WordNote, text: string | null) {
    try { onChange(changeComment(review, doc.blocks, index, note, text, text === null ? undefined : Date.now())) }
    catch (error) { onFailure(errorKey(error)) }
  }
  function focusNote(i: number, start: number) {
    if (frame.current !== null) window.cancelAnimationFrame(frame.current)
    setIndex(i)
    frame.current = window.requestAnimationFrame(() => {
      frame.current = null
      document.getElementById(commentId(i, start))?.focus()
    })
  }
  // The keyed textarea may be replaced by the jump. Select in the commit
  // that mounts it, before a user can move to the filter or start typing.
  useLayoutEffect(() => {
    const jump = footnoteFocus.current
    footnoteFocus.current = null
    if (jump?.target === selection) locate(jump.note)
  }, [selection])
  // Restore a match only in the commit that renders its exact text.
  // Waiting for a frame can overwrite a newer selection (e.g. select all
  // and type), accidentally preserving the suffix of the old paragraph.
  useLayoutEffect(() => {
    const jump = matchFocus.current
    matchFocus.current = null
    const input = editor.current
    if (!jump || !input || jump.target !== selection || jump.query !== query ||
        jump.text !== value || input.value !== value) return
    input.focus()
    input.setSelectionRange(jump.start, jump.end)
    position.current = jump.end
  }, [selection, value, query])
  function findFootnote(i: number, note: WordFootnote) {
    if (i !== index) {
      setQuery("")
      setReplace("")
      setChangedOnly(false)
    }
    if (frame.current !== null) window.cancelAnimationFrame(frame.current)
    frame.current = null
    const target = slideSelection(doc.blocks, i)
    footnoteFocus.current = { target, note }
    setSelection(target)
  }
  function addFootnote(start: number, end: number) {
    const selected = linked?.find(n => n.start === start && n.end === end)
    setCitation({ doc, base: review, index, note: selected ?? { start, end, text: "" } })
  }
  function addNote(start: number, end: number) {
    const current = notes?.get(index)?.find(note => note.start === start && note.end === end)
    try {
      if (!current) onChange(changeComment(review, doc.blocks, index, { start, end }, ""))
      focusNote(index, start)
    } catch (error) { onFailure(errorKey(error)) }
  }
  const canvas = block.slide !== undefined && onSlideChange ? doc.slideCanvases?.get(block.slide) : undefined
  async function changeSlide(item: SlideChange) {
    if (!onSlideChange || block.slide === undefined) return false
    const next = await onSlideChange(block.slide, item)
    if (!next) return false
    setSelection(slideSelection(next.deck.blocks, next.selected))
    setQuery("")
    setChangedOnly(false)
    position.current = 0
    if (frame.current !== null) window.cancelAnimationFrame(frame.current)
    frame.current = window.requestAnimationFrame(() => {
      frame.current = null
      editor.current?.focus({ preventScroll: true })
    })
    return true
  }
  function locate(note: WordNote) {
    editor.current?.focus()
    editor.current?.setSelectionRange(note.start, note.end)
  }
  function select(i: number) {
    if (formulaOpen && i !== index) return
    setFocusGroup(undefined)
    const target = slideSelection(doc.blocks, i)
    position.current = 0
    if (frame.current !== null) window.cancelAnimationFrame(frame.current)
    frame.current = null
    const text = effectiveText(doc.blocks[i], i, review)
    const start = query ? text.indexOf(query) : -1
    matchFocus.current = start < 0 ? null : { target, text, start, end: start + query.length, query }
    setSelection(target)
  }
  function mark(text: string, offset: number) {
    const at = text.indexOf(query, offset)
    if (at === -1) { if (offset) mark(text, 0); return }
    editor.current?.focus()
    editor.current?.setSelectionRange(at, at + query.length)
    position.current = at + query.length
  }
  function replaceOne() {
    const input = editor.current
    if (!query || !input || input.value !== value || query === replace) return
    const { selectionStart, selectionEnd } = input
    const selected = value.slice(selectionStart, selectionEnd) === query
    const next = value.indexOf(query, position.current)
    const at = selected ? selectionStart : next < 0 ? value.indexOf(query) : next
    if (at < 0) return
    let after: string
    try {
      const edits = replaceOccurrence(block, index, value, at, query, replace)
      after = edits.get(index)!
      if (after.length > input.maxLength) { onFailure("errorLimit"); return }
      const nextReview = editReview(review, doc.blocks, edits)
      if (frame.current !== null) window.cancelAnimationFrame(frame.current)
      frame.current = null
      matchFocus.current = { target: selection, text: after, start: at, end: at + replace.length, query }
      onChange(nextReview)
    } catch (error) {
      matchFocus.current = null
      onFailure(errorKey(error))
    }
  }
  function applyReplacements(edits: Map<number, string>) {
    onChange(editReview(review, doc.blocks, edits))
    setIndex(edits.keys().next().value ?? index)
    setQuery("")
    setReplace("")
    setChangedOnly(true)
    setBatch(null)
  }
  function chooseMatches() {
    if (!query || formulaOpen || query === replace) return
    try {
      const plan = planReplacements(doc.blocks, review.value, matching, query, replace)
      if (!plan.matches.length) { onFailure("nothing"); return }
      onFailure("")
      setBatch({ review, plan, filtered: changedOnly })
    } catch (error) {
      onFailure(error instanceof DocumentProblem && error.code === "limit" ? "matchesLimit" : errorKey(error))
    }
  }
  function applySelection(choices: ReadonlySet<number>) {
    if (!batch || batch.review !== review || batch.filtered !== changedOnly ||
      batch.plan.query !== query || batch.plan.replacement !== replace || formulaOpen) return t("matchesChanged")
    try {
      const edits = chosenReplacements(batch.plan, choices, doc.blocks, review.value)
      if (!edits.size) return t("nothing")
      applyReplacements(edits)
      return ""
    } catch (error) { return t(errorKey(error)) }
  }
  function bulk() {
    try {
      const edits = replaceMatches(doc.blocks, review.value, query, replace, matching)
      if (!edits.size) { onFailure("nothing"); return }
      if (!window.confirm(t("confirmAll", { count: edits.size }))) return
      applyReplacements(edits)
    } catch (error) { onFailure(errorKey(error)) }
  }
  function shortcuts(e: KeyboardEvent<HTMLDivElement>) {
    if (!(e.ctrlKey || e.metaKey)) return
    const key = e.key.toLowerCase()
    if (key === "f") {
      e.preventDefault()
      if (findRef.current && e.target !== filter.current) findRef.current.open()
      else filter.current?.select()
      return
    }
    const gridTarget = e.target instanceof HTMLElement && Boolean(e.target.closest("[data-cell]"))
    const noteTarget = e.target instanceof HTMLElement && e.target.hasAttribute("data-note-editor")
    if ((!gridTarget && !noteTarget && e.target !== editor.current) || !["z", "y"].includes(key)) return
    e.preventDefault()
    if (formulaOpen) return
    onChange(revision(review, e.shiftKey || key === "y" ? "redo" : "undo"))
  }

  const changesPanel = doc.format === "docx" && !linked?.length && !value.includes("\n") && <StudioRevisions block={block} text={value} action={action}
    selected={selectedGroup} select={group => setFocusGroup({ index, group })}
    incompatible={review.design.marks.has(index) || !!notes?.has(index) || !!layouts?.has(index) || !!inserts?.has(index) || !!wordImages?.has(index)} decide={choice => {
      try { onChange(wordDecision(review, doc.blocks, index, choice)) }
      catch (error) { onFailure(errorKey(error)) }
    }} />
  return <div className="studio-work studio-review" onKeyDown={shortcuts}>
    <aside>
      <div className="studio-search">
        <Search />
        <input ref={filter} type="search" aria-label={t("filter")} placeholder={t("filter")} maxLength={200} value={query}
          onChange={event => { setQuery(event.currentTarget.value); setMax(100); position.current = 0 }}
          onKeyDown={event => { if (event.key === "Enter" && matching.length) { event.preventDefault(); select(matching[0]) } }} />
      </div>
      <div className="studio-meta">
        <span>{t("matchCount", { count: matching.length })}</span>
        <button type="button" aria-pressed={changedOnly} onClick={() => { setChangedOnly(!changedOnly); setMax(100) }}>
          {t("changedOnly")} · {affected.size}
        </button>
      </div>
      {doc.format === "docx" && <FootnoteIndex doc={doc} state={review} locate={findFootnote} />}
      {pending.length > 0 && <button type="button" className="studio-next-comment" data-testid="word-next" onClick={() => {
        const next = pending.find(item => item.index > index || (item.index === index && item.group > selectedGroup)) ?? pending[0]
        setQuery("")
        setReplace("")
        setChangedOnly(false)
        select(next.index)
        setFocusGroup(next)
        requestAnimationFrame(() => {
          editor.current?.closest(".studio-page")?.scrollTo?.(0, 0)
          editor.current?.closest(".studio-page")?.querySelector<HTMLButtonElement>("[data-testid=word-part-accept], [data-testid=word-accept]")?.focus()
        })
      }}><FileDiff />{t("wordNext", { count: pending.length })}</button>}
      {incomplete && <button type="button" className="studio-next-comment" onClick={() =>
        focusNote(incomplete[0], incomplete[1].find(note => !note.text.trim())!.start)}>{t("goToEmpty")}</button>}
      <div ref={results} className="studio-results">
        {!matching.length && <p>{t("nothing")}</p>}
        {shown.map(i => {
          const text = effectiveText(doc.blocks[i], i, review)
          return <button type="button" key={i} aria-pressed={index === i} disabled={formulaOpen && index !== i} onClick={() => select(i)} data-block-index={i}>
            <span>{label(i)}{(notes?.has(i) || doc.blocks[i].originalComments) && <MessageSquareText aria-label={t("comments")} />}
              {(doc.blocks[i].revision || decisions?.has(i)) && <FileDiff aria-label={t("wordRevision")} />}{affected.has(i) && <Check />}</span>
            <strong dir="auto">{text.slice(0, 95) || (doc.blocks[i].kind === "note" ? t("pdfOriginal", { page: doc.blocks[i].location }) : t("empty"))}</strong>
          </button>
        })}
        {matching.length > shown.length && <button type="button" onClick={() => setMax(max + 100)}>{t("more")}</button>}
      </div>
    </aside>
    <div className="studio-page" data-sheet={sheet} data-pdf={!!currentPage}>
      <div className="studio-tools">
        <h3 title={label(index)}>{label(index)}</h3>
        {block.cell && <button type="button" data-testid="sheet-view" disabled={formulaOpen} aria-pressed={sheet} title={t(doc.format === "docx" ? "tableGrid" : "sheetGrid")} aria-label={t(doc.format === "docx" ? "tableGrid" : "sheetGrid")}
          onClick={() => setShowSheet(previous => !previous)}><Grid3X3 /></button>}
        <button type="button" title={t("undo")} aria-label={t("undo")} disabled={formulaOpen || !review.undo.length} onClick={() => onChange(revision(review, "undo"))}><Undo2 /></button>
        <button type="button" title={t("redo")} aria-label={t("redo")} disabled={formulaOpen || !review.redo.length} onClick={() => onChange(revision(review, "redo"))}><Redo2 /></button>
        <button type="button" title={t("reset")} aria-label={t("reset")} disabled={formulaOpen || (block.addedCell ? !review.value.has(index) : !changed.has(index))} onClick={() => onChange(resetBlock(review, index, block.frame?.anchor))}><RotateCcw /></button>
      </div>
      {readerCitation && <details className="studio-reader-citation" data-testid="reader-citation-guide">
        <summary>{cite(doc.format === "pptx" ? (speakerNotebook ? "guideSlides" : "slideUnavailable")
          : typeof readerCitation !== "string" && readerCitation.options.length > 1 ? "guideSeveral" : "guide")}</summary>
        <p dir="auto">{typeof readerCitation === "string" ? readerCitation : readerCitation.initial.text}</p>
        {typeof readerCitation !== "string" && readerCitation.skipped > 0 &&
          <span>{cite("skipped", { count: readerCitation.skipped })}</span>}
      </details>}
      {doc.format === "docx" && readerCitation && typeof readerCitation !== "string" &&
        <StudioBibliography key={index} doc={doc} state={review} index={index} citations={readerCitation} onChange={onChange} />}
      {doc.format === "docx" && <StudioWordLayout contents={doc.wordContents} index={index} blocks={doc.blocks} review={review}
        onChange={onChange} onError={error => onFailure(errorKey(error))}
        onSelect={i => {
          setChangedOnly(false)
          setQuery("")
          select(i)
          if (frame.current !== null) window.cancelAnimationFrame(frame.current)
          frame.current = window.requestAnimationFrame(() => {
            frame.current = null
            editor.current?.focus()
          })
        }} />}
      {doc.slides && block.slide !== undefined && <StudioSlides blocks={doc.blocks} slides={doc.slides}
        slide={block.slide} review={review} onChange={onChange} onSelect={select} originalSlides={originalSlides}
        onDuplicate={onSlideChange && doc.copySlide && (() => void changeSlide("duplicate"))}
        onRemove={onSlideChange && doc.deleteSlide && doc.slides.length > 1 ? () => void changeSlide("delete") : undefined} />}
      {doc.speakerNotes && block.speaker !== undefined && (
        <StudioSpeaker key={"speaker-" + block.speaker} index={block.speaker} notes={doc.speakerNotes} review={review}
          notebook={speakerNotebook}
          onChange={onChange} onError={error => onFailure(errorKey(error))} />
      )}
      {(block.frame || canvas) && <div className="studio-shape-actions">
        {canvas && <StudioSlideInsert key={block.slide} page={canvas} slide={block.slide!}
          blocks={doc.blocks} review={review} onInsert={changeSlide} />}
        {canvas && doc.editPhoto && <StudioSlidePhoto key={"photo:" + block.slide} doc={doc} slide={block.slide!}
          review={review} onSave={changeSlide} />}
        {block.frame && <StudioSlidePosition key={block.frame.part} frame={block.frame}
          blocks={doc.blocks} review={review} onChange={onChange} />}
      </div>}
      {doc.format === "pptx" && <StudioSlideCharts blocks={doc.blocks} index={index} review={review} onChange={onChange} />}
      {doc.unreviewedNotes && <p className="studio-caption">{t("speakerProtected")}</p>}
      {query && (
        <div className="studio-replace">
          <input value={replace} onChange={event => setReplace(event.currentTarget.value)} placeholder={t("replacement")} aria-label={t("replacement")} maxLength={500} />
          <button type="button" disabled={!value.includes(query) || !!block.choice || block.kind === "boolean"} aria-label={t("nextMatch")} title={t("nextMatch")} onClick={() => mark(value, position.current)}><ArrowDown /></button>
          <button type="button" disabled={block.protectedText || !!block.choice || !value.includes(query) || query === replace || ["number", "formula", "boolean"].includes(block.kind)}
            aria-label={t("replaceOne")} title={t("replaceOne")} onClick={replaceOne}><Replace /></button>
          <button type="button" ref={batchTrigger} disabled={formulaOpen || query === replace} onClick={chooseMatches}
            aria-haspopup="dialog" aria-label={t("chooseMatches")} title={t("chooseMatches")}><ListChecks /></button>
          <button type="button" disabled={formulaOpen || query === replace} onClick={bulk}>{t("replaceAll")}</button>
        </div>
      )}
      {batch && <StudioReplacements plan={batch.plan} filtered={batch.filtered} label={label}
        dismiss={() => setBatch(null)} restore={() => {
          const target = batchTrigger.current ?? editor.current ?? filter.current
          target?.focus({ preventScroll: true })
        }} apply={applySelection} />}
      {sheet && <StudioSheet doc={doc} index={index} review={review} onPivot={onPivot}
        onRefresh={onRefresh} formulaOpen={formulaOpen} setFormulaOpen={setFormulaOpen} onSelect={next => {
        position.current = 0
        setIndex(next)
      }} onChange={onChange} onError={error => onFailure(error === null ? "" : errorKey(error))} onEdit={() => {
        if (editor.current) editor.current.select()
        else document.getElementById("studio-revision")?.focus()
      }} />}
      {doc.pdf && currentPage && <StudioPdf pdf={doc.pdf} page={currentPage.page} review={review} hasNote={!!value} onChange={onChange}
        findRef={findRef} onFindPage={page => {
          const i = doc.blocks.findIndex(row => row.page === page)
          if (i < 0) return
          if (frame.current !== null) window.cancelAnimationFrame(frame.current)
          setChangedOnly(false)
          setQuery("")
          setIndex(i)
          position.current = 0
        }} />}
      {doc.atlas && <AtlasContext book={doc.atlas} blocks={doc.blocks} changes={review.value} selected={index}
        select={i => {
          if (!matching.includes(i)) { setQuery(""); setChangedOnly(false) }
          select(i)
        }} />}
      {block.revision ? changesPanel : block.kind === "note" ? <p className="studio-caption">{t(currentPage?.omit ? "pdfRestore" : "noteHint")}</p> :
        <div className="studio-original">
          <span>{t(block.addedCell ? "rowsInitial" : "original")}</span>
          <p dir="auto">{block.text || t("empty")}</p>
        </div>}
      {!block.choice && <label className="studio-edit-label" htmlFor="studio-revision">
        {typeof action === "object" && unresolvedGroups(block, action).length ? change("preview") :
          block.revision ? t(action ? "wordOutcome" : "wordIfAccepted") :
          currentPage ? (currentPage.omit ? t("pdfOmitted") : t("pdfNote", { page: currentPage.position! })) : t("revision")}
      </label>}
      {block.choice && doc.sav ? (
        <SavChoice key={index} labels={block.choice.labels} value={value} update={text => edit(text, false)} />
      ) : block.choice ? (
        <StudioChoice key={index} name={block.location} choice={block.choice} value={value} onChange={text => edit(text, false)} />
      ) : block.kind === "boolean" ? (
        <label className="studio-checkbox"><input id="studio-revision" type="checkbox" checked={value === "TRUE"} onChange={e => edit(e.target.checked ? "TRUE" : "FALSE", false)} />{label(index)}</label>
      ) : block.styleable && action !== "suggest" ? (
        <StudioEmphasis key={index} editor={editor} text={value} marks={review.design.marks.get(index)}
          highlight={doc.format === "docx"} onComment={block.commentable && !linked?.length ? addNote : undefined}
          onFootnote={block.footnoteTarget && !notes?.has(index) && !value.includes("\n") ? addFootnote : undefined}
          onChange={edit} onStyle={(start, end, style) => {
            try { onChange(toggleEmphasis(review, doc.blocks, index, start, end, style)) }
            catch (error) { onFailure(errorKey(error)) }
          }} />
      ) : (
        <textarea key={index} ref={editor} id="studio-revision" data-testid="studio-revision" spellCheck={false}
          data-source={sourceFormats.has(doc.format) && !doc.atlas} dir={sourceFormats.has(doc.format) && !doc.atlas ? "ltr" : "auto"}
          disabled={currentPage?.omit} readOnly={block.protectedText} maxLength={block.cell ? MAX_CELL_CHARS : MAX_CHARS} value={value} onChange={event => edit(event.target.value)} />
      )}
      {block.fixedTabs !== undefined && <p className="studio-caption" data-testid="word-tabs">
        {t("wordTabTip", { count: block.fixedTabs })}
      </p>}
      {block.splitParagraphs && !action && !linked?.length && <p className="studio-caption" data-testid="word-paragraphs">
        {value.includes("\n") ? t("wordParagraphCount", { count: value.split("\n").length }) : t("wordParagraphTip")}
      </p>}
      {!block.revision && changesPanel}
      {doc.sav && block.cell ? <SavDescription field={doc.sav[block.cell.col - 1]} header={block.cell.row === 1} />
        : block.tracking ? <p className="studio-caption">{t(block.protectedText ? "wordModeProtected" : "wordMode")}</p>
        : block.protectedText && !block.revision && <p className="studio-caption">
          {block.lockedList ? menu("locked") : doc.format === "xlsx" ? doc.pivot ? t("pivotSource", { sheet: doc.pivot.sheet, range: doc.pivot.range }) : t("bookProtected")
            : t(block.lockedFootnotes ? "footnoteProtected" : "commentProtected")}
        </p>}
      {linked?.length ? <FootnoteRows list={linked} text={value} onSelect={locate}
        onEdit={note => setCitation({ index, doc, base: review, note })} /> : null}
      {citation && <FootnoteEditor entry={citation} doc={doc} state={review} locate={findFootnote} readerCitation={readerCitation}
        save={onChange} close={() => setCitation(undefined)} />}
      <StudioComments index={index} text={value} notes={block.originalComments ?? notes?.get(index) ?? []}
        onSelect={locate} onChange={block.protectedText ? undefined : updateNote} />
      <div className="studio-meta">
        <span>{doc.skipped ? t("skipped", { count: doc.skipped }) : ""}</span>
        <span>{t("characters", { count: value.length })}</span>
      </div>
      {doc.format === "xlsx" && !block.protectedText && !block.choice && <p className="studio-caption">{t(block.kind === "formula" || review.design.formulaCells?.has(index) ? "mathHint" : "cellHint")}</p>}
    </div>
  </div>
}

type AnswerVersion = { id: string; format: WriteFormat; label: string; Icon: typeof FileText; build: () => string | SheetDraft[] }

export default function DocumentStudio({ source, prepared, ...props }: Props & { source?: OriginalSource; prepared?: ReadingDraft }) {
  if (prepared) return <StudioSession {...props} start="edit" initial={prepared.document} initialName={prepared.name}
    readerCitation={prepared.citations ?? prepared.citation} initialSheet={prepared.sheet} />
  if (!source) return <StudioSession {...props} />
  return <AttachmentSession key={JSON.stringify([source.reference, source.name])} {...props} source={source} />
}

function AttachmentSession({ source, ...props }: Props & { source: OriginalSource }) {
  const t = useTranslations("studio")
  const { name, reference } = source
  const target = legacyTarget(name)
  const [initial, setInitial] = useState<{ doc: EditableCopy; history?: TextHistory }>()
  const [problem, setProblem] = useState("")
  const [attempt, setAttempt] = useState(0)
  const convert = !!target
  const confirm = convert && attempt === 0
  useEffect(() => {
    if (confirm || initial) return
    const session = captureAuthSession()
    const controller = new AbortController()
    const { signal } = controller
    const timer = window.setTimeout(() => {
      controller.abort()
      setProblem(convert ? "errorConversionUnavailable" : "errorSourceUnavailable")
    }, convert ? 125000 : 60000)
    // StrictMode mounts effects twice in development. Defer opening the
    // private stream until after the first possible cleanup.
    void Promise.resolve().then(async () => {
      const file = await (convert ? convertAttachment : originalFile)({ name, reference }, signal)
      signal.throwIfAborted()
      const opened = await openDocument(file)
      if (signal.aborted) return
      if (isAuthSessionCurrent(session)) setInitial({
        doc: opened, history: opened.utf16 ? undefined : textHistory({ name, reference }, session),
      })
      else setProblem("errorSourceUnavailable")
    }).catch(cause => {
      if (!signal.aborted) setProblem(cause instanceof DocumentProblem ? errorKey(cause) : "errorSourceUnavailable")
    }).finally(() => window.clearTimeout(timer))
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [attempt, name, reference, initial, confirm, convert])
  if (initial) return <StudioSession {...props} initial={initial.doc} initialName={target?.name ?? name} history={initial.history} />
  return <Dialog open onOpenChange={value => { if (!value) props.onClose() }}>
    <DialogContent className="studio-shell studio-opening" showCloseButton={false}
      data-testid="studio-opening">
      <div className="studio-head">
        <DialogTitle><FileText />{t("editTab")}</DialogTitle>
        <button className="studio-close" type="button" onClick={props.onClose} aria-label={t("close")}><X /></button>
      </div>
      <div className="studio-opening-info">
        <DialogDescription asChild className="text-inherit text-[length:inherit]">
          <strong dir="auto">{name}</strong>
        </DialogDescription>
        {confirm && target ? <>
          <p>{t("convertIntro", { format: target.format.toUpperCase() })}</p>
          <p>{t("convertCheck")}</p>
        </> : problem ? <p role="alert">{t(problem)}</p> :
          <p role="status"><PensandoBars size={16} /> {t(convert ? "converting" : "reading")}</p>}
      </div>
      <div className="studio-bottom">
        <button type="button" onClick={props.onClose}>{t(confirm || problem ? "close" : convert ? "stopConversion" : "stopReading")}</button>
        {(confirm || ["errorSourceUnavailable", "errorVersionUnavailable", "errorConversionUnavailable", "errorConversionBusy"].includes(problem)) &&
          <button type="button" data-testid="studio-start-read" className="studio-primary" onClick={() => {
          setProblem("")
          setAttempt(value => value + 1)
        }}>{t(confirm ? "convertCopy" : "retryReading")}</button>}
      </div>
    </DialogContent>
  </Dialog>
}

type CreationSheet = SheetDraft & { form?: PdfFormDraft; atlas?: boolean }

function StudioSession({ start, answer, onClose, onAttach, initial, initialName, history, readerCitation, initialSheet }: Props & {
  initialSheet?: ReadingDraft["sheet"]
  initial?: EditableCopy; initialName?: string; history?: TextHistory; readerCitation?: string | ReaderCitations
}) {
  const t = useTranslations("studio")
  const spanish = useLocale().startsWith("es")
  const f = useTranslations("pdfForm")
  const mail = useTranslations("wordMerge")
  const codes = useTranslations("codes")
  const book = useTranslations("reviewBook")
  const cite = useTranslations("readerCitation")
  const text = useTranslations("textVersions")
  const [journal, setJournal] = useState<TextSession | undefined>(() => history && { api: history })
  const [mode, setMode] = useState<Mode>(start)
  const [sourceDoc, setDoc] = useState<EditableCopy | null>(initial ?? null)
  const [review, setReview] = useState(() => {
    const empty = freshReview()
    return initialSheet ? designReview(empty, { ...empty.design, initialWorksheet: true }) : empty
  })
  // The first undo step swaps verified workbooks. Later edits remain ordinary
  // overlays. Retain no file bytes in snapshots and never reuse a stale tab.
  const added = sourceDoc === initial && review.design.initialWorksheet ? initialSheet : undefined
  const doc = review.design.slideDeck ?? added?.document ?? sourceDoc
  const pictureBytes = doc?.presentationBytes ?? doc?.wordPictureBytes
  const [sourceName, setSourceName] = useState(initialName ?? "")
  const [copyDialog, setCopyDialog] = useState<CopyDialog | null>(null)
  const [focus, setCopyFocus] = useState<CopyFocus>()
  const copyFocus: CopyFocus | undefined = added ? { index: added.index, notice: cite("sheetAdded", { name: added.name }) } : focus
  // Keep an independently created copy downloadable before any further edits.
  const [generated, setGeneratedCopy] = useState<File | null>(null)
  const generatedCopy = added?.file ?? generated
  // Filenames aren't unique. Even a different file named the same way must
  // start at its first block with no stale selection, filters or search text.
  const [sourceVersion, setSourceVersion] = useState(0)
  const [format, setFormat] = useState<WriteFormat>("docx")
  const [name, setName] = useState("")
  // Non-spreadsheet drafts always have one page. Store the formula choice
  // on its own sheet, so another table can safely contain literal examples.
  const [sheets, setSheets] = useState<readonly CreationSheet[]>(() => [singleDraft(answer?.text || "")])
  const [active, setActive] = useState(0)
  const { text: input, math, form } = sheets[active]
  const atlasDraft = format === "json" && !!sheets[active].atlas
  const [basis, setBasis] = useState(answer ? { id: "word", sheets } : null)
  const tables = useMemo(() => answer ? answerTables(answer.text) : [], [answer])
  const versions: AnswerVersion[] = answer ? [
    { id: "word", format: "docx", label: t("answerWord"), Icon: FileText, build: () => answer.text },
    ...(answer.sources.length ? [{
      id: "links", format: "docx" as const, label: t("answerWithLinks", { count: answer.sources.length }), Icon: Link2,
      build: () => answer.text + "\n\n" + sourceAppendix(answer.sources, t("answerSourceTitle"), t("answerPartial"), t("answerUnavailable")),
    }] : []),
    { id: "deck", format: "pptx", label: t("answerDeck"), Icon: Presentation, build: () => answerDeck(answer.text, t("answerName")) },
    ...(!tables.length ? [{ id: "rows", format: "xlsx" as const, label: t("answerRows"), Icon: FileSpreadsheet,
      build: () => answerRows(answer.text, t("answerName")) }] : []),
    ...(tables.length > 1 && tables.length <= MAX_SHEETS ? [{
      id: "workbook", format: "xlsx" as const, label: t("answerWorkbook", { count: tables.length }), Icon: FileSpreadsheet,
      build: () => tables.map((text, i) => singleDraft(text, t("answerTable", { n: i + 1 }))),
    }] : []),
    ...tables.slice(0, MAX_SHEETS).map((content, index) => ({
      id: "table-" + (index + 1), format: "xlsx" as const, label: t("answerTable", { n: index + 1 }),
      Icon: FileSpreadsheet, build: () => content,
    })),
  ] : []
  const pdfFindRef = useRef<PdfFindHandle | null>(null)
  const [formulaOpen, setFormulaOpen] = useState(false)
  const [preview, setPreview] = useState(false)
  const [operation, setOperation] = useState<Operation | null>(null)
  const [error, setError] = useState("")
  const [dragging, setDragging] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const [downloaded, setDownloaded] = useState<{ content: readonly SheetDraft[] | Review; format: string; name: string } | null>(null)
  // Keep the unsaved source independent of the native copy's undo history.
  const [draft, setDraft] = useState<{ file: File; saved: boolean } | null>(null)
  const mounted = useRef(false)
  const working = useRef(false)

  const edit = mode === "edit"
  const incomplete = edit && hasEmptyComment(review.design.comments)
  const incompleteForm = !edit && !!form && !!checkFormDraft(form)
  const contentsError = useMemo(() => {
    if (!doc?.wordContents) return ""
    const index = review.design.wordContents === undefined ? doc.wordContents.current : review.design.wordContents
    if (!index) return ""
    try { contentsLines(index, doc.blocks, review.value, review.design.wordLayout, review.design.wordReview) }
    catch { return "tocReview" }
    return ""
  }, [doc, review])
  const chartError = useMemo(() => {
    if (!doc) return ""
    try {
      if (review.design.chart) chartData(doc.blocks, review.value, review.design.formulaCells, review.design.chart)
      if (doc.format === "pptx" && review.value.size) {
        for (const group of slidePlotFields(doc.blocks)) {
          if (plotChanged(group, review.value)) previewPlot(group, doc.blocks, review.value, t("slideGraph", { n: group.ordinal }))
        }
      }
    } catch (cause) {
      if (doc.format === "pptx" && cause instanceof DocumentProblem && cause.code === "chartValues") return "slideGraphValues"
      return errorKey(cause)
    }
    return ""
  }, [doc, review.design.chart, review.design.formulaCells, review.value, t])
  const modified = hasReviewChanges(review)
  const hasContent = edit ? Boolean(doc && (modified || draft || generatedCopy)) : sheets.length > 1 || Boolean(form || input.trim())
  const exportFormat = edit ? doc?.format : format
  const atlasCopy = edit ? !!doc?.atlas : atlasDraft
  const utf16 = edit ? doc?.utf16 : undefined
  const localOnly = !!utf16 || atlasCopy || exportFormat === "ipynb" || exportFormat === "epub" || exportFormat === "sav"
  const ready = hasContent && !incomplete && !incompleteForm && !formulaOpen && !chartError && !contentsError
  const snapshot = { content: edit ? review : sheets, format: edit ? doc?.format || "" : format, name: edit ? sourceName : name }
  const stored = edit && journal?.stored?.review === review && journal.stored.row
  const saved = !!stored || (draft && !modified ? draft.saved : !!downloaded && downloaded.content === snapshot.content &&
    downloaded.format === snapshot.format && downloaded.name === snapshot.name)
  // The person can always reopen the answer. Only prompt to discard actual edits.
  const original = !form && !!basis && basis.sheets.length === sheets.length && sheets.every((sheet, i) =>
    sheet.name === basis.sheets[i].name && sheet.text === basis.sheets[i].text && !sheet.math)
  const dirty = !!journal?.pending || formulaOpen || (hasContent && !saved && !(original && !name && (!edit || (draft && !modified))))
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  useEffect(() => {
    if (!dirty) return
    function leave(event: BeforeUnloadEvent) { event.preventDefault(); event.returnValue = "" }
    window.addEventListener("beforeunload", leave)
    return () => window.removeEventListener("beforeunload", leave)
  }, [dirty])

  function replaceSheets(next: readonly CreationSheet[], index = 0) {
    if (next.reduce((n, sheet) => n + sheet.text.length, 0) > MAX_CHARS) {
      setError("errorLimit")
      return false
    }
    setSheets(next)
    setActive(index)
    if (!next[index].text) setPreview(false)
    setError("")
    return true
  }
  function updateSheet(patch: Partial<CreationSheet>) {
    replaceSheets(sheets.map((sheet, i) => i === active ? { ...sheet, ...patch } : sheet), active)
  }
  function allowed() {
    return !working.current && (!dirty || window.confirm(journal?.pending ? text("leave") : t("discard")))
  }
  function close() { if (allowed()) onClose() }
  function changeMode(next: Mode) {
    if (next === mode || working.current) return
    if (draft) {
      if ((formulaOpen || (modified && !saved)) && !window.confirm(t("discardCopy"))) return
      setDownloaded(draft.saved ? { content: sheets, name, format } : null)
    } else {
      if (!allowed()) return
      setDownloaded(null)
      replaceSheets([singleDraft("")])
      setName("")
    }
    setError("")
    setDraft(null)
    setFormulaOpen(false)
    setDoc(null)
    setJournal(undefined)
    setCopyFocus(undefined)
    setGeneratedCopy(null)
    setReview(freshReview())
    setPreview(false)
    setMode(next)
  }
  function chooseAnswer(version: AnswerVersion, nextFormat = version.format) {
    if (working.current || (!original && dirty && !window.confirm(t("answerReset")))) return
    try {
      const content = version.build()
      const next = typeof content === "string" ? [singleDraft(content)] : content
      if (!replaceSheets(next)) return
      setBasis({ id: version.id, sheets: next })
      setFormat(nextFormat)
      setDownloaded(null)
      setPreview(false)
      setError("")
    } catch (cause) { setError(errorKey(cause)) }
  }
  function startForm() {
    if (working.current || form) return
    const keepText = format === "pdf"
    if (!keepText && dirty && !window.confirm(t("newTemplate"))) return
    const title = keepText && name.trim() ? name.trim().slice(0, 72) : f("paper")
    setPreview(false)
    if (!keepText) { setName(title); setBasis(null) }
    setFormat("pdf")
    replaceSheets([{ ...singleDraft(keepText ? input : ""), form: { title, fields: [
      { ...newFormItem("line", f("sampleName")), required: true },
      { ...newFormItem("radio", f("sampleTime")), options: f("times") },
      newFormItem("area", f("sampleNotes")),
    ] } }])
  }
  function removeFields() {
    if (!window.confirm(f("discard"))) return false
    updateSheet({ form: undefined })
    return true
  }
  function chooseFormat(next: WriteFormat) {
    if (form && next !== "pdf" && !removeFields()) return
    // Translate only unedited versions. A handwritten draft is never
    // silently replaced when the person changes file type.
    if (answer && original) {
      const match = next === "pptx" || next === "odp" ? "deck"
        : ["xlsx", "ods", "tsv"].includes(next) ? (!tables.length ? "rows" : basis?.id.startsWith("table-") ? basis.id : "table-1")
        : ["docx", "pdf", "odt", "md", "txt"].includes(next) ? (basis?.id === "links" ? "links" : "word") : null
      const version = versions.find(v => v.id === match)
      if (version && basis?.id !== match) return chooseAnswer(version, next)
    }
    if (format === "xlsx" && next !== format && sheets.length > 1 &&
      !window.confirm(t("oneSheetOnly", { name: sheets[active].name }))) return
    if (format !== next && (atlasDraft || format === "xlsx" || next === "xlsx")) replaceSheets([singleDraft(input)])
    setFormat(next)
    setPreview(false)
    setError("")
  }
  function loadTemplate(key: Template) {
    if (dirty && !window.confirm(t("newTemplate"))) return
    setError("")
    setBasis(null)
    setFormat(templates[key])
    setName(t(key))
    replaceSheets([{ ...singleDraft(example(key, spanish)), atlas: key === "tplAtlas" }])
    setPreview(false)
  }
  async function draftFile() {
    const blob = form ? await (await import("@/lib/documents/pdf")).createPdf(input, form, spanish)
      : atlasDraft ? (await import("@/lib/documents/atlassian-create")).createAtlas(input)
        : format === "xlsx" ? await createWorkbook(sheets) : await createDocument(format, input, false, spanish ? "es" : "en")
    return resultFile(blob, name || t(answer ? "answerName" : "untitled"), format, false)
  }
  async function changeDeck(source: number, item: SlideChange) {
    if (!doc || working.current || formulaOpen || chartError || contentsError) return null
    working.current = true
    setError("")
    setOperation(item === "delete" ? "removingSlide" : item === "duplicate" ? "duplicating" : "inserting")
    try {
      const { review: next, selected } = item === "delete" ? await deleteSlideReview(review, doc, source)
        : item === "duplicate" ? await duplicateSlideReview(review, doc, source)
        : "kind" in item ? await photoReview(review, doc, source, item)
        : await insertShapeReview(review, doc, source, item)
      if (!mounted.current) return null
      setReview(next)
      return { selected, deck: next.design.slideDeck! }
    } catch (cause) {
      const failure = item === "delete" ? "errorSlideRemove" : item === "duplicate" ? "errorSlideCopy" : "errorItem"
      if (mounted.current) setError(cause instanceof DocumentProblem && cause.code === "limit" ? "errorLimit" : failure)
      return null
    } finally {
      working.current = false
      if (mounted.current) setOperation(null)
    }
  }
  async function open(source?: File | "draft") {
    if (!source || working.current || (source === "draft" ? edit || !ready : !allowed())) return
    working.current = true
    setOperation(source === "draft" ? "creating" : "reading")
    setError("")
    try {
      const file = source === "draft" ? await draftFile() : source
      if (legacyTarget(file.name)) throw new DocumentProblem("legacyLocal")
      const copy = source !== "draft" && /\.(?:sav|zsav|por)$/i.test(file.name)
        ? await (await import("@/lib/documents/statistical-sav-reader")).openStudioSav(file)
        : await openDocument(file)
      if (!mounted.current) return
      setFormulaOpen(false)
      setDoc(copy)
      setJournal(undefined)
      setCopyFocus(undefined)
      setGeneratedCopy(null)
      setReview(freshReview())
      setSourceName(file.name)
      setSourceVersion(version => version + 1)
      setDownloaded(null)
      setDraft(source === "draft" ? { file, saved } : null)
      if (source !== "draft") {
        replaceSheets([singleDraft("")])
        setName("")
      }
      setMode("edit")
    } catch (cause) {
      if (mounted.current) setError(errorKey(cause))
    } finally {
      working.current = false
      if (mounted.current) setOperation(null)
    }
  }
  function selectFiles(files: FileList | null) {
    if (!files?.length || working.current || copyDialog) return
    if (files.length === 1) { void open(files[0]); return }
    if (edit && (!doc || doc.pdf) && Array.from(files).every(file => /\.pdf$/i.test(file.name))) {
      setCopyDialog({ kind: "merge", files: Array.from(files) })
    } else setError("errorInvalid")
  }
  function currentBytes(source: () => ArrayBuffer) {
    return async () => doc && modified ? (await doc.save(review.value, review.design)).arrayBuffer() : source()
  }
  async function refreshPivot() {
    if (!doc?.pivot || !modified || !ready || working.current || copyDialog) return
    const { name: summary } = doc.pivot
    working.current = true
    setError("")
    setOperation("creating")
    try {
      const file = resultFile(await doc.save(review.value, review.design), sourceName, "xlsx", true)
      const copy = await openDocument(file)
      if (!mounted.current) return
      if (copy.pivot?.name !== summary) throw new DocumentProblem("verify")
      working.current = false
      adoptSheet(file, copy, summary, t("pivotUpdated"))
    } catch (cause) {
      if (mounted.current) setError(errorKey(cause))
    } finally {
      working.current = false
      if (mounted.current) setOperation(null)
    }
  }
  function closeCopyDialog() { setCopyDialog(null) }
  function adoptSheet(file: File, copy: EditableCopy, sheet: string, notice?: string) {
    adoptCopy(file, copy, false, {
      index: Math.max(0, copy.blocks.findIndex(block => block.cell?.sheet === sheet)), notice,
    })
  }
  function adoptCopy(file: File, copy: EditableCopy, downloaded: boolean, focus?: CopyFocus, row?: TextVersion) {
    if (working.current || (dirty && !window.confirm(row ? text("replace") : t(focus ? "appendSwitch" : "mergeSwitch")))) return
    const empty = freshReview()
    setReview(empty)
    setDoc(copy)
    setGeneratedCopy(file)
    setCopyFocus(focus)
    setJournal(row && journal ? { api: journal.api, stored: { row, review: empty } } : undefined)
    if (!row) setSourceName(file.name)
    setSourceVersion(version => version + 1)
    setDownloaded(downloaded ? { content: empty, name: file.name, format: copy.format } : null)
    setDraft(null)
    replaceSheets([singleDraft("")])
    setName("")
    setPreview(false)
    setFormulaOpen(false)
    setError("")
    closeCopyDialog()
  }
  function drop(e: DragEvent) {
    e.stopPropagation()
    if (!e.dataTransfer.types.includes("Files")) return
    e.preventDefault()
    setDragging(false)
    selectFiles(e.dataTransfer.files)
  }
  async function downloadWord() {
    if (!doc || working.current || copyDialog) return
    working.current = true
    setError("")
    setOperation("creating")
    try {
      const value = review.value.get(0) ?? doc.blocks[0].text
      if (!value.trim()) throw new DocumentProblem("noContent")
      const blob = doc.format === "txt" ? await (await import("@/lib/chat/document-editor")).plainTextToDocxBlob(value)
        : await createDocument("docx", value)
      if (mounted.current) downloadCopy(resultFile(blob, sourceName.slice(0, sourceName.lastIndexOf(".")), "docx", false))
      // A rendered Word export may interpret Markdown. Keep the source
      // marked unsaved until it is separately downloaded or verified.
    } catch (cause) {
      if (mounted.current) setError(errorKey(cause))
    } finally {
      working.current = false
      if (mounted.current) setOperation(null)
    }
  }
  function finishDownload(file: File) {
    downloadCopy(file)
    if (draft && !modified) setDraft({ ...draft, saved: true })
    setDownloaded(snapshot)
  }
  function downloadForCalculation() {
    if (copyDialog?.kind !== "recalculate" || working.current) return
    closeCopyDialog()
    if (!ready || review !== copyDialog.review) return
    try { finishDownload(copyDialog.file) } catch (cause) { setError(errorKey(cause)) }
  }
  async function exportFile(attach: boolean) {
    if (!ready || working.current || copyDialog) return
    if (attach && journal?.pending && !window.confirm(text("leave"))) return
    const sheetCount = edit ? doc?.worksheetCount ?? 0 : sheets.length
    if (attach && sheetCount > 1 && !window.confirm(t("bookConsent", { count: sheetCount }))) return
    if (attach && localOnly) return
    if (attach && readerCitation && doc === initial && edit && doc?.format === "docx" &&
      !window.confirm(cite("confirmAttach"))) return
    if (attach && (edit ? doc && hasPresenterContent(doc, review.design.speakerNotes) :
      (format === "pptx" || format === "odp") && /^[ \t]*:::notes[ \t]*$/m.test(input)) && !window.confirm(t("speakerConsent"))) return
    if (attach && edit && doc?.format === "pdf" && review.design.pdfHighlights?.some(mark => mark.text.trim()) &&
      !window.confirm(t("pdfAttachMarks"))) return
    if (attach && edit && doc?.format === "docx" && doc.blocks.some((block, i) => {
      const choice = review.design.wordReview?.get(i)
      return choice === "suggest" || unresolvedGroups(block, choice).length > 0
    }) && !window.confirm(t("wordAttachConfirm"))) return
    working.current = true
    setError("")
    setOperation(attach ? "sending" : "creating")
    try {
      const file = edit && doc ? generatedCopy && !modified ? generatedCopy : draft && !modified ? draft.file :
        resultFile(await doc.save(review.value, review.design), sourceName, doc.format, true) : await draftFile()
      if (!mounted.current) return
      if (edit && doc?.format === "xlsx") {
        const { xlsxCalculationPending } = await import("@/lib/xlsx-client")
        const pending = await xlsxCalculationPending(await file.arrayBuffer())
        if (!mounted.current) return
        if (pending) {
          if (attach) setError("errorRecalculate")
          else setCopyDialog({ kind: "recalculate", file, review })
          return
        }
      }
      if (attach) {
        const received = await onAttach(file)
        if (!mounted.current) return
        if (received) onClose()
        else setError("errorAttach")
      } else finishDownload(file)
    } catch (cause) {
      if (mounted.current) setError(attach && !(cause instanceof DocumentProblem) ? "errorAttach" : errorKey(cause))
    } finally {
      working.current = false
      if (mounted.current) setOperation(null)
    }
  }

  return (
    <Dialog open onOpenChange={value => { if (!value) close() }}>
      <DialogContent className="studio-shell" showCloseButton={false} data-testid="document-studio"
        onEscapeKeyDown={event => {
          if (copyDialog) return
          if (pdfFindRef.current?.close()) { event.preventDefault(); return }
          if (!formulaOpen) return
          event.preventDefault()
          setFormulaOpen(false)
          setError("")
          document.getElementById("studio-formula-toggle")?.focus({ preventScroll: true })
        }}
        onPaste={event => event.stopPropagation()}
        onDragEnter={event => { event.stopPropagation(); if (event.dataTransfer.types.includes("Files")) setDragging(true) }}
        onDragOver={event => { event.stopPropagation(); if (event.dataTransfer.types.includes("Files")) event.preventDefault() }}
        onDragLeave={event => { event.stopPropagation(); if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false) }}
        onDrop={drop}
        onKeyDown={event => {
          if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
            event.preventDefault()
            void exportFile(false)
          }
        }}>
        <div className="studio-head">
          <DialogTitle><FileText />{t("title")}</DialogTitle>
          <div role="group" aria-label={t("title")} className="studio-tabs">
            <button type="button" data-testid={draft ? "studio-return" : undefined} disabled={!!operation} aria-pressed={!edit}
              onClick={() => changeMode("new")}>{t(draft ? "draftTab" : "newTab")}</button>
            <button type="button" disabled={!!operation} aria-pressed={edit} onClick={() => changeMode("edit")}>{t("editTab")}</button>
          </div>
          <button type="button" className="studio-close" aria-label={t("close")} onClick={close} disabled={!!operation}><X /></button>
        </div>
        <input hidden ref={fileInput} data-testid="studio-picker" type="file" multiple={edit && (!doc || !!doc.pdf)} accept={OPEN_EXTENSIONS + ",.sav"} onChange={event => {
          selectFiles(event.currentTarget.files)
          event.currentTarget.value = ""
        }} />
        <fieldset disabled={!!operation} className="studio-body" data-dragging={dragging}>
          {!edit ? (
            <div className="studio-work studio-create">
              <aside>
                <label>{t("format")}
                  <select data-testid="studio-format" value={format} onChange={e => chooseFormat(e.target.value as WriteFormat)}>
                    {FORMAT_GROUPS.map(group => (
                      <optgroup key={group.label} label={t(group.label)}>
                        {group.formats.map(f => <option key={f} value={f}>{formats[f] || f.toUpperCase()} (.{f})</option>)}
                      </optgroup>
                    ))}
                  </select>
                </label>
                <label>{t("name")}
                  <input value={name} placeholder={t(answer ? "answerName" : "untitled")} data-testid="studio-name" maxLength={96} onChange={e => setName(e.target.value)} />
                </label>
                {answer ? <div className="studio-templates studio-answer" role="group" aria-label={t("answerFrom")}>
                  <h3>{t("answerFrom")}</h3>
                  {versions.map(version => <button type="button" key={version.id} data-testid={"answer-" + version.id}
                    aria-pressed={original && basis?.id === version.id} onClick={() => chooseAnswer(version)}>
                    <version.Icon aria-hidden />{version.label}
                    {original && basis?.id === version.id ? <Check aria-hidden /> : <ArrowUpRight aria-hidden />}
                  </button>)}
                  {tables.length > MAX_SHEETS && <p className="studio-caption">{t("answerTableLimit", { count: MAX_SHEETS })}</p>}
                </div> : <div className="studio-templates">
                  <h3>{t("templates")}</h3>
                  <button type="button" disabled={!!form} onClick={startForm} data-testid="form-template">
                    <ClipboardList />{f("launch")}<ArrowUpRight />
                  </button>
                  {(Object.keys(templates) as Template[]).map(key => {
                    const Icon = icons[key]
                    return <button type="button" key={key} onClick={() => loadTemplate(key)}><Icon />{t(key)}<ArrowUpRight /></button>
                  })}
                </div>}
              </aside>
              <div className="studio-page">
                <div className="studio-tools">
                  {form ? <button type="button" className="form-remove" data-testid="form-remove" onClick={removeFields}>
                    {f("back")}
                  </button> : <>
                    <label htmlFor="studio-source">{t("content")}</label>
                    <button type="button" aria-pressed={preview} disabled={!input} onClick={() => setPreview(!preview)}>{t(preview ? "write" : "examples")}</button>
                  </>}
                  <button type="button" className="studio-refine" data-testid="studio-refine" disabled={!ready}
                    onClick={() => void open("draft")}><FileDiff aria-hidden />{t("refine")}</button>
                </div>
                {form ? <StudioPdfForm draft={form} intro={input}
                  change={next => updateSheet({ form: next })} setIntro={text => updateSheet({ text })} /> : <>
                  {format === "pdf" && <button type="button" className="studio-add-fields" data-testid="form-start" onClick={startForm}>
                    <ClipboardList aria-hidden />{f("start")}
                  </button>}
                  {format === "json" && <label className="atlas-toggle">
                    <input data-testid="atlas-toggle" type="checkbox" checked={atlasDraft} onChange={e => {
                      updateSheet({ atlas: e.target.checked })
                      setPreview(false)
                    }} />
                    {t("atlasToggle")}
                  </label>}
                  <p className="studio-caption">{t(preview ? "previewHint" : atlasDraft ? "atlasHint" : hint(format))}</p>
                  {format === "xlsx" && <StudioWorkbook sheets={sheets} active={active} onChange={replaceSheets}
                    onSelect={i => { setActive(i); setError(""); if (!sheets[i].text) setPreview(false) }} />}
                  {preview ? <ContentPreview input={input} format={atlasDraft ? "docx" : format} /> :
                    <textarea id="studio-source" data-testid="studio-source" value={input} maxLength={MAX_CHARS}
                      data-source={sourceFormats.has(format) && !atlasDraft} dir={sourceFormats.has(format) && !atlasDraft ? "ltr" : "auto"}
                      spellCheck={false} onChange={e => updateSheet({ text: e.target.value })} />}
                  <div className="studio-meta"><span>.{format}</span>
                    {hint(format) === "hintSheet" && <StudioTransfer disabled={!input.trim()} source={{
                      mode: "draft", text: input, tsv: format === "tsv", formulas: format === "xlsx" && math,
                    }} />}
                    {sheets.length > 1 && <span>{t("sheetSummary", { current: active + 1, count: sheets.length })}</span>}
                    <span>{t("characters", { count: input.length })}</span>
                  </div>
                </>}
                {format === "xlsx" && <>
                  <label className="studio-checkbox">
                    <input type="checkbox" checked={math} onChange={e => updateSheet({ math: e.target.checked })} />
                    {t(sheets.length > 1 ? "mathSheet" : "math")}
                  </label>
                  {math && <p className="studio-caption">{t("mathHint")}</p>}
                </>}
                {["html", "qdc", "csv", "sps"].includes(format) && <p className="studio-caption">{t("exchange")}</p>}
              </div>
            </div>
          ) : doc ? (
            <>
              <div className="studio-file"><FileText /><span dir="auto">{sourceName}</span>
                {doc.sav && <SavDictionary key={sourceVersion} fields={doc.sav} cases={doc.blocks.length / doc.sav.length - 1} />}
                {doc.savStudy && <button type="button" className="studio-merge-trigger" aria-haspopup="dialog"
                  data-testid="sav-analyze" disabled={!!operation} onClick={() => setCopyDialog({ kind: "savStudy" })}>
                  <ChartScatter aria-hidden />{t("savAnalyze")}
                </button>}
                {journal && <button type="button" className="studio-text-history" aria-haspopup="dialog"
                  data-testid="studio-versions" onClick={() => setCopyDialog({ kind: "textVersions" })}>
                  <History />{text("title")}
                </button>}
                {["txt", "md", "markdown"].includes(doc.format) && <button type="button" className="studio-text-word"
                  data-testid="studio-text-word" aria-label={text("word")} title={text("word")} onClick={() => void downloadWord()}>
                  <Download />Word
                </button>}
                {doc.workbookBytes && <button type="button" className="studio-merge-trigger" data-testid="sheet-start"
                  disabled={formulaOpen || !!chartError} onClick={() => setCopyDialog({ kind: "sheet" })}>
                  <Sheet />{t("appendOpen")}
                </button>}
                {doc.sourceDigest && doc.blocks.length > 0 && <button type="button" className="studio-merge-trigger studio-book-launch"
                  data-testid="review-book-open" aria-haspopup="dialog" title={book("title")} aria-label={book("title")}
                  disabled={!!operation || formulaOpen || incomplete} onClick={() => setCopyDialog({ kind: "reviewBook" })}>
                  <FileSpreadsheet aria-hidden />{book("open")}
                </button>}
                {doc.wordTemplateBytes && <button type="button" className="studio-merge-trigger"
                  data-testid="codes-open" aria-haspopup="dialog" title={codes("title")}
                  disabled={!!operation || !!contentsError || incomplete} onClick={() => setCopyDialog({ kind: "categories" })}>
                  <Tags aria-hidden />{codes("open")}
                </button>}
                {doc.wordTemplateBytes && <button type="button" className="studio-merge-trigger word-merge-open"
                  aria-haspopup="dialog" aria-label={mail("title")} title={mail("title")} data-testid="word-merge-start"
                  disabled={!!operation || !!contentsError} onClick={() => setCopyDialog({ kind: "wordMerge" })}>
                  <Mails />{mail("open")}
                </button>}
                {pictureBytes && doc.blocks.length > 0 && <button type="button" className="studio-merge-trigger"
                  data-testid="picture-start" disabled={!!chartError} onClick={() => setCopyDialog({ kind: "picture" })}>
                  <ImagePlus />{t("pictureTitle")}
                </button>}
                {doc.pdf && <button type="button" className="studio-merge-trigger" data-testid="merge-start" onClick={() => setCopyDialog({ kind: "merge", files: [] })}>
                  <FileStack />{t("mergeTitle")}
                </button>}
                <button type="button" onClick={() => fileInput.current?.click()}>{t("chooseAnother")}</button></div>
              {doc.notebook ? <StudioNotebook key={sourceVersion} book={doc.notebook} review={review}
                onFailure={setError} onChange={next => { setReview(next); setError("") }} /> :
              !doc.blocks.length && pictureBytes ?
                <div className="studio-picture-only">
                  {doc.format === "docx" ? <FileText /> : <Presentation />}
                  <p>{t(doc.format === "docx" ? "pictureWord" : "pictureDeck")}</p>
                  <button type="button" className="studio-primary" data-testid="picture-start"
                    onClick={() => setCopyDialog({ kind: "picture" })}><ImagePlus />{t("pictureTitle")}</button>
                </div> :
              <ReviewPanel key={added ? "cited-sheet" : sourceVersion} initialFocus={copyFocus} findRef={pdfFindRef} doc={doc} review={review} formulaOpen={formulaOpen} setFormulaOpen={setFormulaOpen}
                readerCitation={sourceDoc === initial && (doc.format === "docx" || doc.format === "pptx") ? readerCitation : undefined}
                onRefresh={doc.pivot && modified && ready ? refreshPivot : undefined}
                onPivot={doc.workbookBytes && doc.canAddPivot && !chartError ? (sheet, range) => setCopyDialog({ kind: "pivot", sheet, range }) : undefined}
                originalSlides={review.design.originalSlideCount ?? sourceDoc?.slides?.length}
                onSlideChange={(doc.copySlide || doc.insertShape || doc.deleteSlide) && !chartError ? changeDeck : undefined}
                onFailure={setError} onChange={next => { if (!working.current) { setReview(next); setError("") } }} />}
            </>
          ) : (
            <div className="studio-drop">
              <FileUp />
              <h3>{t("drop")}</h3><p>{t("dropHint")}</p>
              <div className="studio-drop-actions">
                <button type="button" className="studio-primary" onClick={() => fileInput.current?.click()}>{t("open")}</button>
                <button type="button" data-testid="merge-start" onClick={() => setCopyDialog({ kind: "merge", files: [] })}><FileStack />{t("mergeTitle")}</button>
              </div>
              <p>{t("formats")}</p><p>{t("savOpenHint")}</p><p>{t("fileHint")}</p><p>{t("legacyHint")}</p>
            </div>
          )}
        </fieldset>
        {(error || contentsError || chartError || incomplete) && <div role="alert" className="studio-error">{t(error || contentsError || chartError || "errorCommentEmpty")}</div>}
        <div className="studio-bottom">
          <DialogDescription asChild className="text-inherit text-[length:inherit]">
            <div className="studio-status" role="status">
              {operation ? <><PensandoBars size={16} />{t(operation)}</> : formulaOpen ? t("formulaPending") :
                journal?.pending ? text("waiting") : stored ? <><Check />{text("saved", { n: stored.version })}</> :
                doc?.pivot && modified ? t("pivotPending") : saved ?
                <><Check />{t("downloaded")}</> : journal ? <><LockKeyhole />{text("local")}</> :
                utf16 ? <><LockKeyhole />{t("unicodeLocal", { order: utf16 })}</> :
                atlasCopy ? <><LockKeyhole />{t("atlasLocal")}</> :
                localOnly && exportFormat === "sav" ? <><LockKeyhole />{t("savLocal")}</> : copyFocus?.notice && !modified ?
                <><Check />{copyFocus.notice}</> : <><LockKeyhole />{review.design.chart ? t("chartStatus", { range: review.design.chart.range }) : t(localOnly ? exportFormat === "epub" ? "epubLocal" : "nbLocal" : initial && initial === doc && edit ? "attachmentLocal" : "local")}</>}
            </div>
          </DialogDescription>
          {(!edit || doc) && <>
            {!localOnly && <button type="button" disabled={!ready || !!operation} data-testid="studio-attach" onClick={() => void exportFile(true)}><Paperclip />{t("attach")}</button>}
            <button type="button" disabled={!ready || !!operation} data-testid="studio-download" className="studio-primary" onClick={() => void exportFile(false)}>
              <Download />{t(edit && ((!draft && !generatedCopy) || modified) ? "copy" : "download")}
            </button>
          </>}
        </div>
        {copyDialog?.kind === "recalculate" && <Dialog open onOpenChange={open => { if (!open) closeCopyDialog() }}>
          <DialogContent showCloseButton={false} className="max-h-[90dvh] w-[calc(100%-2rem)] overflow-y-auto rounded-xl p-5">
            <DialogTitle>{t("calculationTitle")}</DialogTitle>
            <DialogDescription>{t("calculationWarning")}</DialogDescription>
            <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
              <Button type="button" variant="outline" onClick={closeCopyDialog}>{t("calculationCancel")}</Button>
              <Button type="button" className="h-auto min-h-10 whitespace-normal" onClick={downloadForCalculation}
                data-testid="studio-recalculate">{t("calculationDownload")}</Button>
            </div>
          </DialogContent>
        </Dialog>}
        {copyDialog?.kind === "textVersions" && doc && journal && <StudioTextVersions
          doc={doc} review={review} name={sourceName} modified={modified} session={journal}
          onChange={setJournal} onClose={closeCopyDialog}
          onOpen={(row, file, copy) => adoptCopy(file, copy, false, undefined, row)} />}
        {copyDialog?.kind === "sheet" && doc?.workbookBytes && <StudioAddSheet doc={doc} sourceName={sourceName} tables={tables}
          materialize={currentBytes(doc.workbookBytes)} onClose={closeCopyDialog}
          onEdit={adoptSheet} />}
        {copyDialog?.kind === "pivot" && doc?.workbookBytes && doc.canAddPivot && <StudioPivot doc={doc} sourceName={sourceName}
          sheet={copyDialog.sheet} range={copyDialog.range} materialize={currentBytes(doc.workbookBytes)}
          onClose={closeCopyDialog} onEdit={(file, copy, sheet) => adoptSheet(file, copy, sheet, t("pivotCreated"))} />}
        {copyDialog?.kind === "reviewBook" && doc?.sourceDigest && <StudioReviewWorkbook
          key={sourceVersion} doc={doc} name={sourceName} review={review} onClose={closeCopyDialog}
          onChange={(next, index) => {
            if (working.current) return
            setReview(next)
            setCopyFocus({ index })
            setSourceVersion(version => version + 1)
            setError("")
            closeCopyDialog()
          }} />}
        {copyDialog?.kind === "categories" && doc?.wordTemplateBytes && <StudioWordCategories
          materialize={currentBytes(doc.wordTemplateBytes)} changed={modified} onClose={closeCopyDialog} />}
        {copyDialog?.kind === "savStudy" && doc?.savStudy && <StudioSavStudy key={sourceVersion}
          read={doc.savStudy} changes={review.value} name={sourceName} onClose={closeCopyDialog} />}
        {copyDialog?.kind === "wordMerge" && doc?.wordTemplateBytes && <StudioWordMerge
          materialize={currentBytes(doc.wordTemplateBytes)} changed={modified} onClose={closeCopyDialog} />}
        {copyDialog?.kind === "picture" && pictureBytes && (doc?.format === "docx" || doc?.format === "pptx") &&
          <StudioOfficePicture sourceName={sourceName} format={doc.format}
            materialize={currentBytes(pictureBytes)} onClose={closeCopyDialog}
            onEdit={(file, copy, focus) => adoptCopy(file, copy, false, focus)} />}
        {copyDialog?.kind === "merge" && <StudioPdfMerge initial={copyDialog.files} onClose={closeCopyDialog} onEdit={adoptCopy}
          current={doc?.pdf ? {
            name: sourceName, changed: modified,
            materialize: async () => modified ? doc.save(review.value, review.design)
              : new Blob([doc.pdf!.previewBytes()], { type: "application/pdf" }),
          } : undefined} />}
      </DialogContent>
    </Dialog>
  )
}

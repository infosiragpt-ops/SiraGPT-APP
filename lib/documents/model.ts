import type { CellCondition, ConditionSheet } from "./workbook-condition"
import type { CellList, ListSheet } from "./workbook-list"
import type { NumberEdits, NumberSheet } from "./workbook-numbers"
import type { SheetView, ViewEdit } from "./workbook-view"

/** Local documents never open a file handle for writing or contact a provider.
 * The editor holds a private source snapshot and an overlay of user changes.
 * Each export applies the overlay to a fresh copy, including after a failure.
 */
export const FORMAT_GROUPS = [
  { label: "formatOffice", formats: ["docx", "xlsx", "pptx", "pdf", "odt", "ods", "odp", "rtf", "epub"] },
  { label: "formatWriting", formats: ["txt", "md", "markdown", "tex", "bib", "rst", "srt", "vtt"] },
  { label: "formatData", formats: ["csv", "tsv", "sps", "qdc", "sql", "json", "jsonl", "ndjson", "xml", "yaml", "yml", "toml", "log"] },
  { label: "formatWeb", formats: ["html", "htm", "css", "scss", "js", "jsx", "ts", "tsx"] },
  { label: "formatCode", formats: ["ipynb", "py", "r", "java", "c", "cpp", "cs", "rb", "rs", "go"] },
] as const
export type WriteFormat = (typeof FORMAT_GROUPS)[number]["formats"][number]
export const WRITE_FORMATS = FORMAT_GROUPS.flatMap<WriteFormat>(group => group.formats)
export const OPEN_EXTENSIONS = WRITE_FORMATS.map(ext => "." + ext).join(",")
const types: Partial<Record<WriteFormat, string>> = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  odt: "application/vnd.oasis.opendocument.text",
  ods: "application/vnd.oasis.opendocument.spreadsheet",
  odp: "application/vnd.oasis.opendocument.presentation",
  rtf: "application/rtf", pdf: "application/pdf", md: "text/markdown", txt: "text/plain", csv: "text/csv",
  tsv: "text/tab-separated-values", json: "application/json", html: "text/html", xml: "application/xml",
  markdown: "text/markdown", jsonl: "application/x-ndjson", ndjson: "application/x-ndjson",
  vtt: "text/vtt", htm: "text/html", yaml: "application/yaml", yml: "application/yaml",
  epub: "application/epub+zip",
  ipynb: "application/x-ipynb+json",
  qdc: "application/xml", sps: "text/plain", tex: "application/x-tex", sql: "application/sql",
}
export const mime = (format: string) => types[format as WriteFormat] ?? "text/plain"
export type Problem = "unsupported" | "limit" | "invalid" | "unsafe" | "noContent" | "protected" | "invalidValue"
  | "paragraphBreak" | "tabCount" | "sourceUnavailable"
  | "versionInvalid" | "versionUnavailable" | "artifactLimit"
  | "legacyLocal" | "conversionBusy" | "conversionUnavailable" | "conversionInvalid"
  | "transferRange" | "transferFormula" | "transferPending" | "transferLabels" | "transferCodes"
  | "savUnsupported" | "savValue" | "savDay" | "datePair"
  | "transferHierarchy" | "transferColumns" | "transferJira" | "studySize"
  | "analysisColumn" | "analysisFilter" | "analysisNumber" | "analysisEmpty" | "analysisPrecision" | "analysisSize"
  | "sheetTitle" | "sheetDuplicate" | "emptySheet"
  | "chartRange" | "chartHeader" | "chartValues" | "chartTitle" | "chartPie"
  | "missingCell" | "invalidTable" | "invalidSlides" | "invalidPdf" | "pdfFieldFit" | "invalidEpub" | "invalidNotebook" | "invalidAdf" | "adfText" | "invalidJson" | "invalidXml" | "encoding" | "verify" | "formula" | "formulaCycle" | "formulaRange" | "footnoteAnchor" | "footnoteText" | "commentAnchor" | "commentEmpty" | "commentOverlap"

export class DocumentProblem extends Error {
  constructor(readonly code: Problem) {
    super(code)
    this.name = "DocumentProblem"
  }
}
export function requireValue<T>(value: T, problem: Problem = "invalid"): asserts value {
  if (!value) throw new DocumentProblem(problem)
}

export const MAX_SOURCE_BYTES = 20 * 1024 * 1024
export const MAX_CHARS = 1_000_000
export const MAX_BLOCKS = 12_000
export const MAX_CELL_CHARS = 32_767
export const MAX_TABLE_TEXT = 4000

export const MAX_SPEAKER_CHARS = 12_000
export const MAX_DECK_NOTES = 200_000
export function checkSpeakerText(text: string) {
  requireValue(typeof text === "string" && !text.includes("\r"), "invalidValue")
  checkText(text, MAX_SPEAKER_CHARS)
  requireValue(text.split("\n").length <= 300, "limit")
}

export type BlockKind = "paragraph" | "header" | "footer" | "slide" | "text" | "cell" |
  "number" | "formula" | "boolean" | "field" | "note"
export type FieldChoice = Readonly<{
  kind: "menu" | "radio" | "list"
  labels: readonly string[]
  multiple: boolean
  canClear: boolean
  required: boolean
}>
export type CellAddress = { sheet: string; row: number; col: number }
export type CellInputRule = {
  type: "number" | "whole" | "text"
  allowBlank: boolean
  choices?: readonly string[]
  min?: number
  max?: number
}
export type SlidePlotKind = "column" | "line" | "bar" | "pie"
export type SlidePlotOrientation = Readonly<{
  firstSliceAngle?: number
  reverseCategories?: boolean
  reverseValues?: boolean
}>
export type TextBlock = {
  kind: BlockKind
  /** Closed PDF options and inline Excel lists use their visible labels.
   * PDF exports resolve native values in the immutable form. */
  choice?: FieldChoice
  /** A stable position in the original package, including invisible siblings.
   * Never use a search result index or the text itself to identify a target. */
  location: string
  /** Coordinates before filtering. Missing / protected cells are never renumbered. */
  cell?: CellAddress
  /** Native chart target on a PowerPoint slide. A1-style references
   * identify the cells in its private, validated backing workbook. */
  plot?: Readonly<{
    id: string; type: SlidePlotKind; ordinal: number; ref: string
    orientation?: SlidePlotOrientation
    row?: number; col?: number; numeric?: boolean
  }>
  /** An existing XLSX numeric cell, eligible for explicit conversion only. */
  formulaTarget?: boolean
  addedCell?: boolean
  /** A literal worksheet input constraint. Formula expressions are never evaluated. */
  inputRule?: CellInputRule
  lockedList?: boolean
  /** Only simple native Word/PowerPoint runs permit selection styling. */
  styleable?: boolean
  /** Individual native text nodes for editable Office paragraphs and rich text cells. */
  nativeRuns?: readonly string[]
  /** Visible main-document paragraphs only. Layout changes are never
   * applied to fields, cells, tracked runs or locked content. */
  wordParagraph?: Readonly<{
    editable: boolean
    /** Can supply an index label without modifying an existing annotation. */
    annotatedLabel?: boolean
    level: number
    style?: string
    nativeLevels: readonly number[]
  }>
  /** Body paragraph ending outside fields and range markers. */
  tableAnchor?: boolean
  /** Printable area in whole mm, only for simple body paragraphs. */
  wordImageArea?: Readonly<{ width: number; height: number }>
  /** Existing Word annotations are read-only. Do not move their anchors. */
  protectedText?: boolean
  originalComments?: readonly WordNote[]
  /** Native footnotes refer to a point at the end of selected text. */
  footnoteTarget?: boolean
  originalFootnotes?: readonly WordFootnote[]
  lockedFootnotes?: boolean
  commentable?: boolean
  /** Simple Word body runs. A pending revision can be decided, never overwritten. */
  canSuggest?: boolean
  /** New paragraphs are supported only for simple unprotected Word body text. */
  splitParagraphs?: boolean
  /** Number of inline Word controls that must stay in the paragraph. */
  fixedTabs?: number
  /** Keep tracking enabled when the source requested it. */
  tracking?: boolean
  revision?: readonly WordSegment[]
  /** Ordered groups of native revision ids. No author or timestamp in the client state. */
  revisionIds?: readonly string[]
  /** Unrotated, independent shape in the source slide's own coordinate space. */
  frame?: SlideFrame
  /** First visible block of this slide, regardless of presentation order. */
  speaker?: number
  /** Stable zero-based index in a deck that supports reordering. */
  slide?: number
  /** Page anchor of an appendix note, always in original zero-based order. */
  page?: number
  text: string
}
export function validateWordTabs(count: number, text: string) {
  requireValue(!/[\r\n]/.test(text), "paragraphBreak")
  const parts = text.split("\t", count + 2)
  requireValue(parts.length === count + 1, "tabCount")
  return parts
}

export type Changes = ReadonlyMap<number, string>
export type Emphasis = "bold" | "italic" | "underline" | "highlight"
export type Mark = { start: number; end: number; style: Emphasis }
export type WordNote = { start: number; end: number; text: string }
export type WordFootnote = WordNote & { id?: number }
export type WordSegment = { kind: "keep" | "delete" | "insert"; text: string }
export type WordDecision = "accept" | "reject"
export type WordSelections = Readonly<{
  kind: "groups"
  location: string
  ids: readonly string[]
  parts: readonly WordSegment[]
  choices: readonly (WordDecision | null)[]
}>
export type WordAction = "suggest" | WordDecision | WordSelections
export type SheetChart = Readonly<{ sheet: string; kind: "column" | "line"; title: string; range: string }>
export type PdfEntry = Readonly<{ page: number; turns: number; omit: boolean }>
/** Top left, relative to the original unrotated visible box. Each unit
 * is one hundredth of a percent. Rotating never rounds these coordinates. */
export type PdfBox = Readonly<{ x: number; y: number; w: number; h: number }>
export type PdfHighlight = PdfBox & Readonly<{
  page: number
  color: "amber" | "mint" | "blue"
  text: string
}>
export type PdfFrame = Readonly<{
  left: number; bottom: number; right: number; top: number
  turns: number; number: number; generation: number
}>
export type PdfSource = Readonly<{
  frames?: readonly (PdfFrame | null)[]
  count: number
  canReorder: boolean
  canExtract: boolean
  // A PDF.js worker transfers its input buffer. Never transfer the master.
  previewBytes: () => ArrayBuffer
}>
export type WordContents = Readonly<{ title: string; depth: number }>
export type WordContentsState = Readonly<{ current: WordContents | null }>

/** Missing attributes preserve the original, including inherited rules.
 * Lines use Word units of 1/240. Spacing after a paragraph is in points. */
export type WordLayout = Readonly<{
  level?: number
  align?: "left" | "center" | "right" | "both"
  line?: number
  after?: number
  pageBreak?: boolean
  keepNext?: boolean
}>
export const MAX_SCENE_SHAPES = 100
/** All values are integers in native English Metric Units (360,000 per cm). */
export type SlideBox = Readonly<{ x: number; y: number; w: number; h: number }>
export type SlidePlacement = SlideBox & { readonly caption?: true }
export type SlidePhoto = Readonly<{ id: string; box: SlideBox; alt: string; layer: number }>
export type SlideFrame = Readonly<{
  part: string; id: string; name: string; anchor: number; layer: number
  width: number; height: number; box: SlideBox
  arrangement?: Readonly<{ count: number; fixed: readonly SlideBox[]; photos?: readonly SlidePhoto[] }>
}>
export type TableAlign = "left" | "center" | "right"
export type WordPhoto = Readonly<{ file: Blob; width: number; height: number }>
export type WordImage = Readonly<{ source: WordPhoto; widthMm: number; alt: string }>
export type WordTable = Readonly<{
  /** Local draft marker only. Never serialized as a custom Word field. */
  bibliography?: true
  rows: readonly (readonly string[])[]
  align: readonly TableAlign[]
  header: boolean
  theme: "navy" | "forest" | "paper"
}>
export type NotebookKind = "markdown" | "code" | "raw"
export type NotebookCell = Readonly<{
  id: string
  kind: NotebookKind
  source: string
}>
export type NotebookDraft = Readonly<{
  cells: readonly NotebookCell[]
  clearOutputs: boolean
}>
export type Notebook = Readonly<{
  minor: number
  cells: readonly (NotebookCell & {
    outputCount: number
    executionCount: number | null
    attachments: number
    executionMetadata: boolean
  })[]
  widgets: boolean
}>
export type SheetArea = Readonly<{
  width: number
  height: number
  filter: boolean
  database: boolean
  /** A plain body table in a DOCX accepts only literal, single-line rows. */
  word?: true
  /** Native row and cell formatting for simple workbooks with no dependencies. */
  sortStyles?: readonly string[]
}>
export type SheetRow = Readonly<{ sheet: string; values: readonly string[]; literal: boolean }>
export type Design = {
  /** The text assigned to each original XML run after explicit replacements. */
  runValues?: ReadonlyMap<number, readonly string[]>
  /** Selects the already materialized workbook for the initial history step.
   * Never saved as an overlay. Undo restores the original workbook. */
  initialWorksheet?: true
  /** Ordered by insertion, preserving stable indices even with interleaved worksheets. */
  sheetRows?: readonly SheetRow[]
  /** Added numeric display rules. Cell values are kept in the ordinary overlay. */
  conditions?: readonly CellCondition[]
  lists?: readonly CellList[]
  viewEdits?: readonly ViewEdit[]
  numberFormats?: NumberEdits
  notebook?: NotebookDraft
  /** At most one native table after each eligible original paragraph. */
  wordTables?: ReadonlyMap<number, WordTable>
  wordImages?: ReadonlyMap<number, WordImage>
  slideBoxes?: ReadonlyMap<number, SlidePlacement>
  insertedShapes?: ReadonlySet<number>
  wordLayout?: ReadonlyMap<number, WordLayout>
  /** Undefined preserves an existing managed index. Null explicitly removes it. */
  wordContents?: WordContents | null
  speakerNotes?: Changes
  chart?: SheetChart
  wordReview?: ReadonlyMap<number, WordAction>
  comments?: ReadonlyMap<number, readonly WordNote[]>
  footnotes?: ReadonlyMap<number, readonly WordFootnote[]>
  marks: ReadonlyMap<number, readonly Mark[]>
  slideOrder?: readonly number[]
  /** Native slide IDs below this count are originals. Copies append after them. */
  originalSlideCount?: number
  /** A validated PPTX after a structural edit. Text edits stay in the overlay. */
  slideDeck?: EditableCopy
  pdfLayout?: readonly PdfEntry[]
  pdfHighlights?: readonly PdfHighlight[]
  formulaCells?: ReadonlySet<number>
}
export type SavField = Readonly<{
  /** Studio's uncompressed SDATE10 fields store seconds, edited as ISO days. */
  isDate?: boolean
  /** Preserve native variable names and F format widths on byte-compressed copies. */
  compressed?: Readonly<{ name: string; width: number }>
  title: string
  decimals: number
  measure: "nominal" | "scale"
  labels: readonly string[]
}>
export type EditableCopy = {
  format: string
  /** Explicit byte order of a UTF-16 source. Keep these downloads local. */
  utf16?: "LE" | "BE"
  /** Computed on demand over the immutable Office package, before edits. */
  sourceDigest?: () => Promise<string>
  /** Fixed dictionary of a supported local numeric system file. */
  sav?: readonly SavField[]
  /** Analyze a review with the original codes, without saving a new file. */
  savStudy?: (changes: Changes) => import("./statistical-study").Dictionary
  wordContents?: WordContentsState
  blocks: readonly TextBlock[]
  /** Count the whole workbook for sharing, including hidden and protected tabs. */
  worksheetCount?: number
  /** Return a fresh source snapshot only for workbooks that can accept a new sheet. */
  workbookBytes?: () => ArrayBuffer
  /** A supported source workbook without a previous pivot cache. */
  canAddPivot?: boolean
  /** Only exposed after recomputing the complete source, cache and report. */
  pivot?: Readonly<{ sheet: string; range: string; name: string }>
  /** Snapshot for the slide picture picker, including decks without text. */
  presentationBytes?: () => ArrayBuffer
  /** Snapshot for the Word picture picker, including image-only documents. */
  wordPictureBytes?: () => ArrayBuffer
  /** Independent copy of the DOCX before applying the current editing session. */
  wordTemplateBytes?: () => ArrayBuffer
  sheetAreas?: ReadonlyMap<string, SheetArea>
  /** Verified native XLSX formatting and eligible original cells by sheet. */
  conditions?: ReadonlyMap<string, ConditionSheet>
  listSheets?: ReadonlyMap<string, ListSheet>
  sheetViews?: ReadonlyMap<string, SheetView>
  numberSheets?: ReadonlyMap<string, NumberSheet>
  /** Original block index of each slide’s first editable text. */
  slides?: readonly number[]
  /** Available for supported, bounded PowerPoint decks. New parts append
   * without shifting existing indices, then the UI applies its ordering. */
  copySlide?: (index: number) => Promise<EditableCopy>
  /** Remove a physical slide only when the surviving package is self-contained. */
  deleteSlide?: (index: number) => Promise<EditableCopy>
  slideCanvases?: ReadonlyMap<number, import("./slide-item").SlideCanvas>
  insertShape?: (index: number, item: import("./slide-item").SlideItem) => Promise<{ deck: EditableCopy; selected: number }>
  editPhoto?: (index: number, item: import("./slide-photo").SlidePhotoChange, boxes?: ReadonlyMap<number, SlideBox>) => Promise<EditableCopy>
  slideBytes?: number
  /** Kept outside projected text and excluded from search and replace. */
  speakerNotes?: Changes
  unreviewedNotes?: boolean
  pdf?: PdfSource
  notebook?: Notebook
  /** An indexed view over an Atlassian Document Format JSON copy. Only the
   * selected literal leaves can change. URLs and account IDs stay opaque. */
  atlas?: import("./atlassian").AtlasIndex
  skipped: number
  save: (changes: Changes, design?: Design) => Promise<Blob>
}

export function checkText(value: string, limit = MAX_CHARS) {
  requireValue(value.length <= limit, "limit")
  requireValue(!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|[\ud800-\udfff]/u.test(value), "encoding")
}

export function checkChanges(blocks: readonly TextBlock[], changes: Changes): void {
  requireValue(changes.size > 0, "noContent")
  let length = 0, changed = false
  for (const [i, text] of changes) {
    requireValue(Number.isInteger(i) && blocks[i] && typeof text === "string")
    checkText(text)
    requireValue((length += text.length) <= MAX_CHARS, "limit")
    changed ||= blocks[i].text !== text
  }
  requireValue(changed, "noContent")
}

export function filename(base: string, format: string, copy = false): string {
  const safe = base.normalize("NFC").replace(/[\u0000-\u001f\u007f<>:"/\\|?*\u202a-\u202e\u2066-\u2069]/g, "_")
    .replace(new RegExp("\\." + format + "$", "i"), "").replace(/^[ .]+|[ .]+$/g, "")
  const stem = Array.from(safe || "Sira").slice(0, 96).join("")
  return stem + (copy ? "-v2" : "") + "." + format
}

type TextEdit = { start: number; end: number; insert: string }

/** Align words so two edits on either side of a styled phrase don't collapse
 * that phrase into the first run. Bound the table per paragraph. Long inputs
 * use just the single changed span, retaining the common prefix and suffix. */
export function alignedEdits(before: string, after: string) {
  const result: TextEdit[] = []
  let a = 0, b = 0
  function change(end: number, until: number) {
    if (a === end && b === until) return
    // Work in UTF-16 offsets, but always edit whole Unicode code points.
    while (a < end && b < until && before.codePointAt(a) === after.codePointAt(b)) {
      const n = (before.codePointAt(a) ?? 0) > 0xffff ? 2 : 1
      a += n
      b += n
    }
    while (end > a && until > b && before[end - 1] === after[until - 1]) {
      const n = /[\udc00-\udfff]/.test(before[end - 1]) ? 2 : 1
      if (n === 2 && before[end - 2] !== after[until - 2]) break
      end -= n
      until -= n
    }
    if (a !== end || b !== until) result.push({ start: a, end, insert: after.slice(b, until) })
  }
  if (before.length + after.length <= 8192) {
    const token = /[\p{L}\p{M}\p{N}]+|\s+|[^\s]/gu
    const x = Array.from(before.matchAll(token)), y = Array.from(after.matchAll(token))
    const row = y.length + 1
    if ((x.length + 1) * row <= 65_536) {
      const lengths = new Uint16Array((x.length + 1) * row)
      // Longest common subsequence by length, prioritising unchanged words.
      for (let i = x.length - 1; i >= 0; i--) {
        for (let j = y.length - 1; j >= 0; j--) {
          const k = i * row + j
          lengths[k] = x[i][0] === y[j][0]
            ? lengths[k + row + 1] + x[i][0].length + (x[i][0].trim() ? 1 : 0)
            : Math.max(lengths[k + 1], lengths[k + row])
        }
      }
      let i = 0, j = 0
      while (i < x.length && j < y.length) {
        const k = i * row + j
        if (x[i][0] === y[j][0]) {
          // After a replacement, prefer the space next to the unchanged
          // suffix. Matching an earlier space inside "Azul 27" would give
          // the number the formatting of the following currency symbol.
          const gap = x[i].index !== a || y[j].index !== b
          if (gap && !x[i][0].trim() && x[i + 1]?.[0] !== y[j + 1]?.[0]) {
            if (lengths[k + 1] === lengths[k]) { j++; continue }
            if (lengths[k + row] === lengths[k]) { i++; continue }
          }
          change(x[i].index, y[j].index)
          a = x[i].index + x[i][0].length
          b = y[j].index + y[j][0].length
          i++
          j++
        } else if (lengths[k + 1] > lengths[k + row]) j++
        else i++
      }
    }
  }
  change(before.length, after.length)
  return result
}

export type RunReplacement = Readonly<{ starts: readonly number[]; query: string; replacement: string }>

// Re-align only inside the chosen occurrences. Two identical adjacent
// words can have different styles, even when deletion leaves the same text.
function* changesForRuns(old: string, next: string, exact?: RunReplacement): Generator<TextEdit> {
  if (!exact) {
    yield* alignedEdits(old, next)
    return
  }
  const { starts, query, replacement } = exact
  const local = alignedEdits(query, replacement)
  let previous = 0
  for (const start of starts) {
    requireValue(Number.isInteger(start) && start >= previous && query && old.startsWith(query, start))
    previous = start + query.length
    for (const part of local) {
      yield { start: start + part.start, end: start + part.end, insert: part.insert }
    }
  }
}

export function changeRuns(values: readonly string[], next: string, exact?: RunReplacement): string[] {
  if (values.length === 1) return [next]
  const old = values.join("")
  if (old === next) return values.slice()
  const changes = changesForRuns(old, next, exact)
  let cursor = 0, skip = 0
  let step = changes.next()
  const result = values.map((run, index) => {
    const start = cursor, end = cursor += run.length
    let text = ""
    while (!step.done) {
      const change = step.value
      if (change.start >= end && index !== values.length - 1) {
        // Appending letters/digits to a styled word belongs to that word.
        // Prefixes before a separate word still go to its own run.
        const extendsWord = change.start === end && change.end === end &&
          /[\p{L}\p{M}\p{N}]$/u.test(run) && /^[\p{L}\p{M}\p{N}]/u.test(change.insert) &&
          !/^[\p{L}\p{M}\p{N}]/u.test(old.slice(end, end + 2))
        if (!extendsWord) break
      }
      step = changes.next()
      text += old.slice(Math.max(skip, start), change.start) + change.insert
      skip = change.end
    }
    return text + old.slice(Math.max(start, skip), end)
  })
  if (exact) requireValue(step.done && result.join("") === next, "verify")
  return result
}

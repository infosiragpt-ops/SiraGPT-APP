import { wordHeadingStyles } from "../documents/word-defaults"
import { markdownBlocks } from "../documents/markdown-table"
import { checkText, MAX_BLOCKS, requireValue } from "../documents/model"
import DOMPurify from "dompurify"
import { Document, Packer, Paragraph, Tab, TextRun, HeadingLevel, Table, TableRow, TableCell, WidthType, AlignmentType } from "docx"

/**
 * document-editor — orchestrator for the /chat rich-text document editor.
 *
 * Thin, dependency-injected functions that wire the uploaded file's
 * extracted content into the Tiptap editor (markdown), produce client-side
 * exports (.md / .txt / .docx), and persist a manual edit as a FileVersion
 * through the backend edit route (POST /files/:id/edit).
 *
 * Everything here is pure or mock-friendly on purpose:
 *   - `apiClient` is passed in (never imported), so unit tests can stub it.
 *   - DOM-dependent helpers (markdownToDocxBlob, buildExportBlob) are split
 *     from the string-only ones (sanitizeContentForEditor,
 *     contentToMarkdown) so the pure core runs in any runtime.
 */

export type DocExportFormat = "md" | "txt" | "docx"

export type EditorSaveResult = {
  fileId: string
  version: {
    id: string
    version: number
    filename: string
    summary: string | null
    createdAt: string
    downloadUrl?: string | null
  }
}

export type EditorSaveOptions = {
  /** apiClient — injected so tests can pass a fake. */
  apiClient: unknown
  fileId: string
  /** The edited markdown. */
  markdown: string
  chatId?: string
  summary?: string
}

/** Minimal shape of the apiClient surface this module needs. */
export type EditorApiClient = {
  saveDocumentEdit?: (fileId: string, body: { content: string; chatId?: string; summary?: string }) => Promise<unknown>
  getFileContent?: (id: string) => Promise<string>
  request?: (endpoint: string, options?: { method?: string; body?: string }) => Promise<unknown>
}

const MAX_EDIT_SURFACE_CHARS = 1_000_000

function fallbackApiClient(client: unknown): EditorApiClient {
  return (client || {}) as EditorApiClient
}

/**
 * Strip dangerous markup from an uploaded file's raw extracted content so it
 * can be handed to the editor. `extractedText` is plain text in practice, but
 * some pipelines may return HTML-ish or script-laden payloads (fragmented
 * preprocessing, pasted web content, sketchy PDFs), so this is the single
 * funnel every raw source passes through.
 */
export function sanitizeContentForEditor(raw: string): string {
  if (!raw) return ""
  const text = String(raw)
    // Normalize exotic newlines so markdown rendering is stable.
    .replace(/\r\n?/g, "\n")
    .replace(/\u0000/g, "")
  if (!text.trim()) return ""
  const sanitized = DOMPurify.sanitize(text, { SAFE_FOR_TEMPLATES: false })
  // DOMPurify returns TrustedHTML in strict DOMPurify builds; convert to string.
  return typeof sanitized === "string" ? sanitized : String(sanitized)
}

/**
 * Map extracted plain text to editor markdown.
 *
 * Kept lossless for real documents: the extracted text is the user's content,
 * so we preserve it verbatim instead of mangling it. The one explicit
 * normalization is folding multiple consecutive blank lines into a single one,
 * because Tiptap's markdown round-trip collapses runs of empty paragraphs and
 * a stack of blank lines would produce a confusing diff when the user saves.
 */
export function contentToMarkdown(raw: string, _format?: string): string {
  const text = sanitizeContentForEditor(raw)
  if (!text) return ""
  // Single newline → Tiptap paragraph split (marked parses `\n` as a soft
  // break, so convert to real paragraph boundaries for editability).
  return text.replace(/\n{3,}/g, "\n\n").trim()
}

function wordTable(rows: string[][]): Table {
  const width = Math.floor(9026 / rows[0].length)
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    columnWidths: rows[0].map(() => width),
    rows: rows.map((row, i) => new TableRow({
      tableHeader: i === 0,
      children: row.map(text => new TableCell({
        width: { size: width, type: WidthType.DXA },
        ...(i === 0 ? { shading: { fill: "ECF2FF" } } : {}),
        children: [new Paragraph({
          children: [new TextRun({ text, bold: i === 0 })],
          spacing: { before: 70, after: 70 },
        })],
      })),
    })),
  })
}

/**
 * Convert markdown to a minimal .docx Blob using the repo's existing `docx`
 * stack (same style as lib/download-utils.ts). Headings map to heading
 * paragraphs, GFM tables to real docx tables, everything else to plain
 * paragraphs. Inline markers (** , _, `, links, task boxes) are lightly
 * parsed into rich TextRuns; anything else stays literal text.
 */
export async function markdownToDocxBlob(markdown: string): Promise<Blob> {
  checkText(markdown || "")
  let blocks = 0

  const inlineRunRegex = /(\*\*[^*]+\*\*|_[^_]+_|`[^`]+`|\[[^\]]+\]\([^)]+\)|^- \[[ xX]\] |^- )/g
  const parseInline = (text: string): TextRun[] => {
    const parts = text.split(inlineRunRegex)
    return parts.filter(Boolean).map((part) => {
      if (/^\*\*[^*]+\*\*$/.test(part)) {
        return new TextRun({ text: part.slice(2, -2), bold: true })
      }
      if (/^_[^_]+_$/.test(part)) {
        return new TextRun({ text: part.slice(1, -1), italics: true })
      }
      if (/^`.+`$/.test(part)) {
        return new TextRun({ text: part.slice(1, -1), font: "Consolas" })
      }
      const linkMatch = part.match(/^\[([^\]]+)\]\(([^)]+)\)$/)
      if (linkMatch) {
        // docx v8 doesn't expose hyperlink on TextRun; a plain text run keeps
        // the label readable in the exported file.
        return new TextRun({ text: `${linkMatch[1]} (${linkMatch[2]})` })
      }
      return new TextRun({ text: part })
    })
  }

  const children: Array<Paragraph | Table> = []

  for (const block of markdownBlocks(markdown || "")) {
    blocks += block.kind === "table" ? block.rows.length * block.rows[0].length : 1
    requireValue(blocks <= MAX_BLOCKS, "limit")
    if (block.kind === "table") {
      children.push(wordTable(block.rows))
      continue
    }
    const line = block.text
    if (block.kind === "code") {
      children.push(new Paragraph({ children: [new TextRun({ text: line, font: "Consolas" })] }))
      continue
    }
    const trimmed = line.trim()
    if (!trimmed) {
      children.push(new Paragraph({ children: [new TextRun({ text: "" })] }))
      continue
    }

    // Task list items → checkbox paragraphs.
    const taskMatch = trimmed.match(/^- \[([ xX])\]\s+(.+)$/)
    if (taskMatch) {
      children.push(new Paragraph({
        children: [
          new TextRun({ text: taskMatch[1].toLowerCase() === "x" ? "☑ " : "☐ " }),
          ...parseInline(taskMatch[2]),
        ],
        indent: { left: 320 },
        spacing: { after: 80 },
      }))
      continue
    }

    // Headings.
    const headingMatch = trimmed.match(/^(#{1,6})\s+(.+)$/)
    if (headingMatch) {
      const level = headingMatch[1].length
      const headingLevel = ([
        HeadingLevel.HEADING_1,
        HeadingLevel.HEADING_2,
        HeadingLevel.HEADING_3,
        HeadingLevel.HEADING_4,
        HeadingLevel.HEADING_5,
        HeadingLevel.HEADING_6,
      ])[level - 1] || HeadingLevel.HEADING_3
      children.push(new Paragraph({ children: parseInline(headingMatch[2]), heading: headingLevel }))
      continue
    }

    const bulletMatch = trimmed.match(/^[-*+]\s+(.+)$/)
    if (bulletMatch) {
      children.push(new Paragraph({
        children: [new TextRun({ text: "• " }), ...parseInline(bulletMatch[1])],
        indent: { left: 320 },
        spacing: { after: 80 },
      }))
      continue
    }

    const numberedMatch = trimmed.match(/^\d+[.)]\s+(.+)$/)
    if (numberedMatch) {
      children.push(new Paragraph({
        children: [new TextRun({ text: `${trimmed.match(/^\d+/)?.[0]}. ` }), ...parseInline(numberedMatch[1])],
        indent: { left: 320 },
        spacing: { after: 80 },
      }))
      continue
    }

    const blockquoteMatch = trimmed.match(/^>\s?(.+)$/)
    if (blockquoteMatch) {
      children.push(new Paragraph({
        children: [new TextRun({ text: blockquoteMatch[1], italics: true })],
        indent: { left: 480 },
        spacing: { after: 80 },
      }))
      continue
    }

    const hrMatch = trimmed.match(/^(?:-{3,}|\*{3,}|_{3,})$/)
    if (hrMatch) {
      children.push(new Paragraph({
        alignment: AlignmentType.CENTER,
        children: [new TextRun({ text: "—".repeat(12) })],
        spacing: { after: 120 },
      }))
      continue
    }

    children.push(new Paragraph({
      children: parseInline(line),
      spacing: { after: 120 },
    }))
  }

  return wordBlob(children)
}

/** Plain text must never be interpreted as Markdown, even if it starts with
 * a heading marker, table delimiters, a task or an apparent code fence. */
export async function plainTextToDocxBlob(text: string): Promise<Blob> {
  checkText(text)
  requireValue(text.trim(), "noContent")
  const lines = text.split(/\r\n?|\n/, MAX_BLOCKS + 1)
  let count = lines.length
  requireValue(count <= MAX_BLOCKS, "limit")
  return wordBlob(lines.map(line => {
    const parts = line.split("\t", MAX_BLOCKS + 1)
    count += parts.length - 1
    requireValue(count <= MAX_BLOCKS, "limit")
    return new Paragraph({ children: [new TextRun({
      children: parts.flatMap((part, i) => i === 0 ? [part] : [new Tab(), part]),
    })] })
  }))
}

function wordBlob(children: Array<Paragraph | Table>) {
  const doc = new Document({
    styles: { default: wordHeadingStyles() },
    sections: [{ children }],
  })
  return Packer.toBlob(doc)
}

/**
 * Build a client-side export blob for the edited markdown.
 * Returns `{ blob, filename }`; `filename` is derived from the base name.
 */
export async function buildExportBlob(
  markdown: string,
  format: DocExportFormat,
  baseName = "documento",
): Promise<{ blob: Blob; filename: string }> {
  const safeBase = (baseName || "documento")
    .replace(/\.(md|markdown|txt|docx)$/i, "")
    .trim() || "documento"
  if (format === "docx") {
    const blob = await markdownToDocxBlob(markdown)
    return {
      blob,
      filename: `${safeBase}.docx`,
    }
  }
  const type = format === "md" ? "text/markdown;charset=utf-8" : "text/plain;charset=utf-8"
  return {
    blob: new Blob([markdown || ""], { type }),
    filename: `${safeBase}.${format}`,
  }
}

/**
 * Legacy adapter for clients without receipt support. Only return a server
 * acknowledgement. A missing or ambiguous response is never a saved copy.
 * Interactive editors should use textHistory for read-back verification.
 */
export async function saveEditedDocument(options: EditorSaveOptions): Promise<EditorSaveResult> {
  const { fileId, markdown, chatId, summary } = options
  const client = fallbackApiClient(options.apiClient)
  const body = {
    content: markdown,
    ...(chatId ? { chatId } : {}),
    ...(summary ? { summary } : {}),
  }

  const remote = (await (client.saveDocumentEdit
    ? client.saveDocumentEdit(fileId, body).catch(() => null)
    : (typeof client.request === "function"
        ? client.request(`/files/${encodeURIComponent(fileId)}/edit`, {
            method: "POST",
            body: JSON.stringify(body),
          }).catch(() => null)
        : null)))

  const row = remote as Partial<EditorSaveResult> | null
  const version = row?.version
  if (row?.fileId !== fileId || !version || typeof version.id !== "string" ||
      !/^[\w-]{1,128}$/.test(version.id) || !Number.isSafeInteger(version.version) ||
      version.version <= 0 || typeof version.filename !== "string" ||
      typeof version.createdAt !== "string" || !Number.isFinite(Date.parse(version.createdAt))) {
    throw new Error("document_save_unconfirmed")
  }
  return {
    fileId,
    version: {
      id: version.id, version: version.version, filename: version.filename,
      summary: typeof version.summary === "string" ? version.summary : null,
      createdAt: version.createdAt, downloadUrl: null,
    },
  }
}

/** Sanity guard used by the panel to avoid sending a multi-MB blob. */
export function isEditorContentWithinLimits(markdown: string): boolean {
  return typeof markdown === "string" && markdown.length <= MAX_EDIT_SURFACE_CHARS
}
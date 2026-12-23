import type { AnswerLink } from "../chat/answer-source"
import { markdownBlocks } from "./markdown-table"
import { MAX_BLOCKS, MAX_CELL_CHARS, MAX_CHARS, requireValue } from "./model"
import { tableSource } from "./slide-table"
import { slideOutline } from "./structured-text"

export function sourceAppendix(sources: readonly AnswerLink[], title: string, partial: string, unavailable: string) {
  return ["## " + title, ...sources.map(link =>
    "[" + link.n + "] " + (link.url || unavailable) + (link.partial ? " (" + partial + ")" : ""))].join("\n\n")
}

function quoted(field: string) {
  return /[",;\t\r\n]/.test(field) ? '"' + field.replace(/"/g, '""') + '"' : field
}

/** For prose the safe spreadsheet conversion is one labelled column with
 * one cell per source line, even for dates or quoted text with commas. */
export function answerRows(text: string, columnTitle: string) {
  const rows = [columnTitle, ...text.split("\n")]
  requireValue(rows.length <= MAX_BLOCKS && rows.every(row => row.length <= MAX_CELL_CHARS), "limit")
  return rows.map(row => row ? quoted(row) : '""').join("\n")
}

export function answerTables(text: string): string[] {
  const tables: string[] = []
  for (const block of markdownBlocks(text)) {
    if (block.kind !== "table" || block.rows.length < 2) continue
    const { rows } = block
    if (rows.length * rows[0].length > MAX_BLOCKS || rows.some(row =>
      row.some(value => value.length > MAX_CELL_CHARS))) continue
    // Commas inside fields, including headers, cannot change detection.
    const table = rows.map(row => row.map(quoted).join("\t")).join("\n")
    if (table.length <= MAX_CHARS) tables.push(table)
  }
  return tables
}

// Wrap long answers at words first. For an unbroken token use graphemes
// when available, Unicode scalar boundaries on older browsers.
function* linesOf(text: string) {
  if (text.length <= 108) { if (text) yield text; return }
  requireValue(text.length <= 80 * 470, "limit")
  const segmenter = typeof Intl.Segmenter === "function" ? new Intl.Segmenter() : null
  let rest = text
  while (rest.length > 108) {
    let end = rest.lastIndexOf(" ", 108)
    if (end <= 0) {
      end = 108
      if (segmenter) end = segmenter.segment(rest.slice(0, 128)).containing(108)?.index ?? 108
      else if (/[\udc00-\udfff]/.test(rest[end])) end--
      requireValue(end > 0, "invalidSlides")
    }
    yield rest.slice(0, end).trim()
    rest = rest.slice(end).trimStart()
  }
  if (rest) yield rest
}

function plain(text: string) {
  return text.replace(/\*\*([^*\n]+)\*\*/g, "$1").replace(/[\x60]([^\x60\n]+)[\x60]/g, "$1").trim()
}

/** Deterministic, editable outline, never an automatic summary. Each body
 * point is prefixed so text like "---" or ":::notes" cannot become a hidden
 * note or an unintended slide break when the native writer parses it. */
export function answerDeck(text: string, fallback: string): string {
  const pages: string[] = []
  let heading = ""
  let lines: string[] = []
  let length = 0
  let table = false
  function flush() {
    if (!heading && !lines.length) return
    requireValue(pages.length < 80, "limit")
    pages.push(["# " + (heading || fallback), ...lines].join("\n"))
    lines = []
    length = 0
    table = false
  }
  function push(value: string) {
    for (const line of linesOf(value)) {
      if (!line) continue
      if (lines.length >= 7 || length + line.length > 470) flush()
      lines.push("- " + line)
      length += line.length
    }
  }
  for (const block of markdownBlocks(text)) {
    if (block.kind === "table") {
      const source = tableSource(block.rows)
      if (!source) {
        for (const row of block.rows) push(row.join(" | "))
        continue
      }
      // A page break inside a table repeats both the slide title and
      // column headings. Never strand a header without a data row.
      const [header, rule, ...rows] = source
      if (table) flush()
      for (const row of rows) {
        const needed = table ? row.length : header.length + rule.length + row.length
        if (lines.length + (table ? 1 : 3) > 7 || length + needed > 470) flush()
        if (!table) {
          lines.push(header, rule)
          length += header.length + rule.length
          table = true
        }
        lines.push(row)
        length += row.length
      }
      continue
    }
    if (block.kind === "code") { push(block.text.trim()); continue }
    const value = block.text.trim()
    if (/^---+$/.test(value)) { flush(); heading = ""; continue }
    const title = value.match(/^#{1,6}\s+(.+)$/)
    if (title) {
      flush()
      const next = plain(title[1])
      heading = next.length <= 92 && next !== ":::notes" ? next : ""
      if (!heading) push(next)
    } else push(plain(value.replace(/^[-*•+]\s+/, "")))
  }
  flush()
  const outline = pages.join("\n---\n")
  slideOutline(outline)
  return outline
}

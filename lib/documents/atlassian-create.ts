import { editAtlassian } from "./atlassian"
import { markdownBlocks } from "./markdown-table"
import { checkText, MAX_BLOCKS, MAX_CHARS, mime, requireValue } from "./model"

type Node = { type: string; content?: Node[]; text?: string; attrs?: Record<string, string | number> }

function literal(text: string): Node {
  return { type: "text", text }
}

function paragraph(text: string): Node {
  const content: Node[] = []
  for (const [line, value] of text.replace(/\r\n?/g, "\n").split("\n").entries()) {
    if (line) content.push({ type: "hardBreak" })
    if (value) content.push(literal(value))
  }
  return { type: "paragraph", content }
}

function table(rows: readonly (readonly string[])[]): Node {
  const width = rows[0]?.length
  requireValue(width && rows.every(row => row.length === width), "invalidTable")
  requireValue(width <= 50 && rows.length <= 1001 && width * rows.length <= 2500, "limit")
  return { type: "table", content: rows.map((row, y) => ({
    type: "tableRow", content: row.map(value => ({
      type: y ? "tableCell" : "tableHeader",
      content: [paragraph(value)],
    })),
  })) }
}

function verified(content: Node[]) {
  const values: string[] = []
  function read(nodes: Node[]) {
    for (const node of nodes) {
      if (node.type === "text" && node.text) values.push(node.text)
      if (node.content) read(node.content)
    }
  }
  read(content)
  requireValue(values.some(value => value.trim()), "noContent")
  requireValue(values.length <= MAX_BLOCKS, "limit")
  const json = JSON.stringify({ version: 1, type: "doc", content }) + "\n"
  checkText(json, MAX_CHARS)
  const reopened = editAtlassian(new TextEncoder().encode(json).buffer)
  requireValue(reopened && reopened.blocks.length === values.length &&
    reopened.blocks.every((item, i) => item.text === values[i]), "verify")
  return new Blob([json], { type: mime("json") })
}

/** New ADF body for a table of literal values. No content is interpreted
 * as Markdown, a formula, a mention, a link or an executable macro. */
export function atlasTable(rows: readonly (readonly string[])[]) {
  let length = 0
  for (const row of rows) {
    for (const cell of row) {
      checkText(cell)
      requireValue((length += cell.length) <= MAX_CHARS, "limit")
    }
  }
  return verified([table(rows)])
}

/** Bounded Markdown subset for a new ADF body, using the same rectangular
 * tables and fences as Word. Inline text is always literal. */
export function createAtlas(input: string) {
  checkText(input)
  requireValue(input.trim(), "noContent")
  const content: Node[] = []
  let group: Node | undefined
  let order: number | undefined
  let code: string[] = []
  let count = 0, cells = 0
  function finishCode() {
    const text = code.join("\n")
    if (text) content.push({ type: "codeBlock", content: [literal(text)] })
    code = []
  }
  for (const part of markdownBlocks(input)) {
    requireValue(++count <= MAX_BLOCKS, "limit")
    if (part.kind === "code") {
      code.push(part.text)
      group = undefined
      continue
    }
    if (code.length) finishCode()
    if (part.kind === "table") {
      requireValue((cells += part.rows.length * part.rows[0].length) <= 2500, "limit")
      content.push(table(part.rows))
      group = undefined
      continue
    }
    const value = part.text
    const bullet = /^(?:[-*•]|([1-9]\d{0,5})\.)[ \t]+(\S.*)$/.exec(value)
    if (bullet) {
      const ordinal = bullet[1] ? Number(bullet[1]) : undefined
      const type = ordinal ? "orderedList" : "bulletList"
      if (!group || group.type !== type || (ordinal && ordinal !== order)) {
        group = { type, content: [], ...(ordinal ? { attrs: { order: ordinal } } : {}) }
        content.push(group)
      }
      group.content!.push({ type: "listItem", content: [paragraph(bullet[2])] })
      order = ordinal ? ordinal + 1 : undefined
      continue
    }
    group = undefined
    if (!value.trim()) continue
    const heading = /^(#{1,6})[ \t]+(\S.*)$/.exec(value)
    if (heading) content.push({ type: "heading", attrs: { level: heading[1].length }, content: [literal(heading[2])] })
    else if (/^> \S/.test(value)) content.push({ type: "blockquote", content: [paragraph(value.slice(2))] })
    else content.push(paragraph(value))
  }
  finishCode()
  return verified(content)
}

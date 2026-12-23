/** Recognize only complete rectangular Markdown tables. A malformed table
 * remains plain text, including any extra cells, instead of losing columns.
 * Both Word and the answer-to-sheet workflow use this exact interpretation. */
export type MarkdownBlock =
  | { kind: "line" | "code"; text: string }
  | { kind: "table"; rows: string[][] }

function fields(line: string): string[] | null {
  if (!line.includes("|")) return null
  const text = line.trim()
  const cells: string[] = []
  let start = text.startsWith("|") ? 1 : 0
  let escaped = false, part = ""
  for (let i = start; i < text.length; i++) {
    const ch = text[i]
    if (ch === "|") {
      if (escaped) part = part.slice(0, -1) + "|"
      else {
        cells.push(part.trim())
        if (cells.length > 512) return null
        start = i + 1
        part = ""
      }
    } else part += ch
    escaped = ch === "\\" && !escaped
  }
  if (start < text.length) cells.push(part.trim())
  return cells.length > 0 && cells.length <= 512 ? cells : null
}

function table(lines: string[], start: number) {
  const separator = lines[start + 1]
  if (!separator || !lines[start].includes("|") || !separator.includes("-") || !separator.includes("|")) return null
  const rule = fields(separator)
  if (!rule || rule.some(field => !/^:?-{2,}:?$/.test(field))) return null
  const header = fields(lines[start])
  if (!header || header.length !== rule.length) return null
  const rows = [header]
  let end = start + 2
  while (end < lines.length && lines[end].includes("|") && !/^\s*(?:[\x60]{3}|~{3})/.test(lines[end])) {
    const row = fields(lines[end])
    // Return the consumed span even on failure. Otherwise a long malformed
    // input made of separator rows would be rescanned from each line.
    if (!row || row.length !== header.length) return { rows: null, end: end + 1 }
    rows.push(row)
    end++
  }
  return { rows, end }
}

export function* markdownBlocks(source: string): Generator<MarkdownBlock> {
  const lines = source.replace(/\r\n?/g, "\n").split("\n")
  let fence = ""
  for (let i = 0; i < lines.length; i++) {
    const text = lines[i]
    if (fence) {
      const line = text.trim()
      if (line.startsWith(fence) && /^(?:\x60+|~+)$/.test(line)) fence = ""
      else yield { kind: "code", text }
      continue
    }
    const marker = text.match(/^\s*([\x60]{3,}|~{3,})/)
    if (marker) { fence = marker[1]; continue }
    const parsed = table(lines, i)
    if (!parsed) { yield { kind: "line", text }; continue }
    if (parsed.rows) yield { kind: "table", rows: parsed.rows }
    else for (let j = i; j < parsed.end; j++) yield { kind: "line", text: lines[j] }
    i = parsed.end - 1
  }
}

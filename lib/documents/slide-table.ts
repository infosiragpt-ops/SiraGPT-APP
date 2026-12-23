import { markdownBlocks } from "./markdown-table"

export type SlideTable = {
  at: number
  rows: string[][]
  columns: { width: number; right: boolean }[]
  size: number
}

// All dimensions are in inches on 16:9 slides. Estimate the longest cell
// in each column, including wider capitals and non-Latin glyphs. Don't rely
// on auto-pagination, which can separate speaker notes from their slide.
function measure(text: string) {
  let units = 0
  for (const char of text) {
    units += /[.,:;!'iIl| ]/.test(char) ? 0.4
      : /[mwMW@]/.test(char) ? 1.08
      : /[A-ZÁÉÍÓÚÜÑ]/.test(char) ? 0.82
      : /[\u0020-\u00ff]/.test(char) ? 0.69 : 1.2
  }
  return units
}

function fit(rows: string[][]) {
  const count = rows[0].length
  if (count < 2 || count > 6 || rows.length < 2) return
  const units = Array<number>(count).fill(3)
  for (const row of rows) {
    if (row.length !== count) return
    for (const [j, value] of row.entries()) {
      if (value.length > 108 || value.includes("\t")) return
      units[j] = Math.max(units[j], measure(value))
    }
  }
  const sum = units.reduce((a, b) => a + b, 0)
  const available = 11.5 - 0.42 * count
  const size = Math.min(18, Math.floor(available * 72 / sum))
  if (size < 14) return
  const columns = units.map((width, j) => ({
    width: 0.42 + available * width / sum,
    right: j > 0 && rows.slice(1).every(row => !row[j] || /^[+\-−]?\d[\d., ]*%?$/.test(row[j])),
  }))
  return { rows, columns, size }
}

// The explicit bullet prefix protects answer text (including code) from
// being reinterpreted as a table. Use just one contiguous table per slide.
export function slideTable(source: string[]): SlideTable | undefined {
  if (source.some(line => /^(?:[\x60]{3}|~{3})/.test(line))) return
  const isRow = (line: string) => line.includes("|") && !/^[-*•]\s+/.test(line)
  let index = 0
  for (let i = 0; i < source.length;) {
    if (!isRow(source[i])) {
      if (source[i]) index++
      i++
      continue
    }
    const start = i
    while (i < source.length && isRow(source[i])) i++
    const blocks = [...markdownBlocks(source.slice(start, i).join("\n"))]
    if (blocks.length === 1 && blocks[0].kind === "table") {
      const table = fit(blocks[0].rows)
      if (table) return { at: index, ...table }
    }
    index += i - start
  }
}

/** Preserve table boundaries and literal pipes when turning an answer into
 * an editable outline. Unfitted data stays visible as ordinary text. */
export function tableSource(rows: string[][]) {
  if (!fit(rows)) return
  const line = (row: string[]) => "| " + row.map(cell => cell.replace(/\|/g, "\\|")).join(" | ") + " |"
  const source = [line(rows[0]), line(rows[0].map(() => "---")), ...rows.slice(1).map(line)]
  if (source.every(text => text.length <= 108)) return source
}

type Band = { top: number; height: number } & ({ table: SlideTable } | { text: string })

/** Keep the same body, reading order and usable area in both file formats.
 * The Markdown separator takes up no vertical space on the final slide. */
export function slideBands(lines: string[], table?: SlideTable) {
  const bands: Band[] = []
  const row = 4.12 / Math.max(lines.length - (table ? 1 : 0), 4)
  let top = 2.52
  for (let i = 0; i < lines.length;) {
    if (table && i === table.at) {
      const count = table.rows.length
      const height = count * Math.min(0.84, row - 0.06)
      bands.push({ table, top, height })
      top += height + 0.16
      i += count + 1
    } else {
      bands.push({ text: lines[i++], top, height: row - 0.04 })
      top += row
    }
  }
  return bands
}

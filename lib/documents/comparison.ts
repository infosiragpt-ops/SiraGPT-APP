import { MAX_BLOCKS, requireValue, type BlockKind, type EditableCopy } from "./model"
import { columnName } from "./structured-text"
import { originalFile } from "./original"
import { captureAuthSession, isAuthSessionCurrent } from "../authenticated-fetch"
import type { ComparisonSource } from "./comparison-source"
import { alignText, type TextDifference } from "./text-difference"

export { markDifference, type Fragment } from "./text-difference"
export type Part = { kind: BlockKind; text: string; location: string }
type Region = { before: Part[]; after: Part[] }
export type Difference = TextDifference<Part>
export type Comparison = {
  differences: Difference[]
  omitted: number
  approximate: boolean
  sameBytes: boolean
}

type Snapshot = Pick<EditableCopy, "blocks" | "format" | "skipped" | "speakerNotes" | "unreviewedNotes">

function collect(doc: Snapshot, regions: Map<string, Region>, side: keyof Region) {
  const add = (key: string, kind: BlockKind, location: string, text: string) => {
    let region = regions.get(key)
    if (!region) regions.set(key, region = { before: [], after: [] })
    region[side].push({ kind, location, text })
  }
  for (const [index, block] of doc.blocks.entries()) {
    const { text, location, kind, cell } = block
    if (cell) {
      // Word table coordinates and worksheet addresses are absolute. A missing
      // A2 must never shift A3 or merge the two sheets' A2 cells.
      const address = (cell.sheet ? cell.sheet + " · " : "") + columnName(cell.col) + cell.row
      add("cell:" + address, kind === "paragraph" ? "cell" : kind, address, text)
    } else if (kind === "text") {
      const lines = text.split(/\r\n?|\n/, MAX_BLOCKS + 1)
      requireValue(lines.length <= MAX_BLOCKS, "limit")
      lines.forEach((line, n) => add("lines", kind, String(n + 1), line))
    } else {
      const part = location.split(" · ", 1)[0]
      const indexed = kind === "header" || kind === "footer" || kind === "slide"
      const table = kind === "slide" && / · T\d+ · [A-Z]+\d+$/.test(location)
      const scope = table ? location : indexed ? part : ""
      add(kind + ":" + scope, kind, location, text)
    }
    const note = doc.speakerNotes?.get(index)
    if (note) {
      const slide = location.split(" · ", 1)[0]
      add("speaker:" + slide, "note", slide, note)
    }
  }
}

export function compareDocuments(before: Snapshot, after: Snapshot): Comparison {
  requireValue(before.format === after.format, "unsupported")
  const result: Comparison = { differences: [], approximate: false, sameBytes: false,
    omitted: before.skipped + after.skipped + Number(!!before.unreviewedNotes) + Number(!!after.unreviewedNotes) }
  const regions = new Map<string, Region>()
  const budget = { left: 650_000 }
  collect(before, regions, "before")
  collect(after, regions, "after")
  for (const region of regions.values()) alignText(region, result, budget)
  return result
}

export class CopyMismatch extends Error {}

/** No preview bytes, screenshots, signed URLs or model requests. Read the
 * exact pair serially. A bad input stops before fetching the second file. */
export async function readComparison(source: ComparisonSource, signal: AbortSignal, read = originalFile): Promise<Comparison> {
  const session = captureAuthSession()
  const check = () => {
    signal.throwIfAborted()
    if (!isAuthSessionCurrent(session)) throw new DOMException("Session changed", "AbortError")
  }
  const open = async (file: ComparisonSource["after"]) => {
    check()
    const original = await read(file, signal)
    check()
    const data = await original.arrayBuffer()
    check()
    const hash = await crypto.subtle.digest("SHA-256", data)
    check()
    const actual = Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, "0")).join("")
    if (actual !== file.digest) throw new CopyMismatch()
    const { openDocumentBytes } = await import("./studio")
    check()
    const { format, blocks, skipped, speakerNotes, unreviewedNotes } = await openDocumentBytes(file.name, data)
    check()
    // Drop the editor's closures over the decompressed package before
    // loading the other side. A comparison has no write capability.
    return { format, blocks, skipped, speakerNotes, unreviewedNotes }
  }
  const before = await open(source.before)
  const after = await open(source.after)
  check()
  return { ...compareDocuments(before, after), sameBytes: source.before.digest === source.after.digest }
}

import type { CodexEditorHit, CodexEditorMatches, CodexEditorQuery } from "@/lib/codex/api/types"
import { redactSecretsForLogs } from "@/lib/code-secrets"
import { EDITOR_MAX_BYTES } from "./editor-merge"
import { isEditorPath } from "./file-tree"
import type { Pin } from "./editor-pins"

export type LocalSource = { path: string; revision: string; draft: string }
export type SearchHit = CodexEditorHit & { snapshot?: string }
export type Highlight = Pick<SearchHit, "row" | "column" | "match">
export type SearchPage = { hits: SearchHit[]; scanned: number; skipped: number; drafts: number; truncated: boolean }

const LIMIT = 150
const forbidden = /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069\ud800-\udfff]/u
export function validSearch({ query, filter }: CodexEditorQuery) {
  return !!query.trim() && [query, filter].every(value => value.length <= 128 && !forbidden.test(value) &&
    redactSecretsForLogs(value) === value)
}

function pattern({ query, matchCase, wholeWord }: CodexEditorQuery) {
  const literal = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const word = "[\\p{L}\\p{M}\\p{N}_$]"
  return new RegExp(wholeWord ? "(?<!" + word + ")" + literal + "(?!" + word + ")" : literal, matchCase ? "gu" : "giu")
}

export function unsavedSources(pins: readonly Pin[], active?: LocalSource) {
  const docs = new Map<string, LocalSource>()
  if (active && isEditorPath(active.path)) docs.set(active.path, active)
  for (const { path, held } of pins) {
    if (held && !docs.has(path) && isEditorPath(path)) docs.set(path, { path, revision: held.revision, draft: held.draft })
  }
  return [...docs.values()]
}

function normalized(value: string) {
  return value.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n")
}

// A hit on a saved version must never select a different draft, even if
// both happen to have the same token at that position.
export function canReveal(hit: SearchHit, file: { path: string; revision: string | null; text: string; draft: boolean }) {
  if (hit.path !== file.path || hit.revision !== file.revision ||
    (hit.snapshot !== undefined) !== file.draft || file.draft && hit.snapshot !== file.text) return false
  const text = normalized(file.text)
  let start = 0
  for (let line = 1; line < hit.row; line++) {
    start = text.indexOf("\n", start) + 1
    if (!start) return false
  }
  const index = start + hit.column - 1
  const end = text.indexOf("\n", start)
  return (end < 0 || index + hit.match.length <= end) && text.slice(index, index + hit.match.length) === hit.match
}

// Check the full line before slicing a snippet, including when the private
// field name is too far from the hit to appear in that snippet.
function canPreviewLine(text: string) {
  return text.length <= 2000 &&
    !/password|passwd|token|secret|api[_-]?key|authorization|bearer\s|private.?key|[\w+.-]+:\/\/[^/\s]+@|[a-z0-9_+=/-]{48}/i.test(text) &&
    redactSecretsForLogs(text) === text
}

function context(before: string, match: string, after: string) {
  const line = before + match + after
  if (!canPreviewLine(line)) return {}
  const strip = (s: string) => s.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, " ")
  return { before: strip(before).replace(/^[\udc00-\udfff]/, ""), after: strip(after).replace(/[\ud800-\udbff]$/, "") }
}

function projectHits(input: CodexEditorQuery, remote: CodexEditorMatches) {
  const { hits, scanned, skipped, truncated } = remote
  if (!Array.isArray(hits) || hits.length > LIMIT || !Number.isInteger(scanned) || scanned < 0 ||
    !Number.isInteger(skipped) || skipped < 0 || skipped + scanned > 500 || typeof truncated !== "boolean") {
    throw Error("invalid_search")
  }
  const needle = pattern(input)
  return hits.map(({ path, row, column, revision, match, before, after }) => {
    needle.lastIndex = 0
    if (typeof path !== "string" || !isEditorPath(path) || path.split("/").some(part => part.startsWith(".")) ||
      !path.toLowerCase().includes(input.filter.trim().toLowerCase()) ||
      typeof revision !== "string" || !/^[a-f0-9]{64}$/.test(revision) ||
      ![row, column].every(v => Number.isInteger(v) && v > 0 && v <= EDITOR_MAX_BYTES) ||
      typeof match !== "string" || match.length !== input.query.length || !needle.test(match) ||
      ![before, after].every(s => s === undefined || typeof s === "string" && s.length <= 56)) {
      throw Error("invalid_hit")
    }
    const details = before === undefined || after === undefined ? {} : context(before, match, after)
    return { path, row, column, revision, match, ...details }
  })
}

// Browser-only overlays supersede disk matches, including a draft that
// removes the *last* occurrence. No draft bytes go in the server request.
export function mergeResults(input: CodexEditorQuery, sources: readonly LocalSource[], remote?: CodexEditorMatches): SearchPage {
  if (!validSearch(input)) throw Error("invalid_search")
  const needle = pattern(input)
  const visible = new Set<string>()
  const page: SearchPage = { hits: [], scanned: remote?.scanned ?? 0, skipped: remote?.skipped ?? 0,
    truncated: !!remote?.truncated, drafts: 0 }
  const filter = input.filter.trim().toLowerCase()
  const other = remote ? projectHits(input, remote) : []
  for (const { path, draft, revision } of sources) {
    if (visible.has(path) || !path.toLowerCase().includes(filter)) continue
    visible.add(path)
    if (new TextEncoder().encode(draft).byteLength > EDITOR_MAX_BYTES) { page.skipped++; continue }
    page.drafts++
    const text = normalized(draft)
    let start = 0, row = 1, end = text.indexOf("\n")
    let visibleLine: boolean | undefined
    for (const m of text.matchAll(needle)) {
      if (page.hits.length === LIMIT) return { ...page, truncated: true }
      while (end !== -1 && m.index > end) {
        row++
        visibleLine = undefined
        start = end + 1
        end = text.indexOf("\n", start)
      }
      const lineEnd = end < 0 ? text.length : end
      const offset = m.index + m[0].length
      visibleLine ??= lineEnd - start <= 2000 && canPreviewLine(text.slice(start, lineEnd))
      const details = visibleLine ? context(text.slice(Math.max(start, m.index - 56), m.index),
        m[0], text.slice(offset, Math.min(lineEnd, offset + 56))) : {}
      page.hits.push({ path, row, column: m.index - start + 1, revision, match: m[0], snapshot: draft, ...details })
    }
  }
  for (const hit of other) {
    if (visible.has(hit.path)) continue
    if (page.hits.length === LIMIT) return { ...page, truncated: true }
    page.hits.push(hit)
  }
  return page
}

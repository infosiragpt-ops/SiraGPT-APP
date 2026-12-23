import type { CodingWorkspaceReadyDetail } from "../chat/coding-workspace-event"
import { stableExcerptText } from "../chat/excerpt-safety"
import { safeDraftText } from "./editor-files"
import { isEditorPath } from "./file-tree"

export type QuoteScope = Pick<CodingWorkspaceReadyDetail, "chatId" | "projectId" | "userId">
export type EditorSelection = Readonly<{
  startLineNumber: number
  startColumn: number
  endLineNumber: number
  endColumn: number
}>
export type SelectionRead = Readonly<{ range: EditorSelection; text: string }> | "multiple" | null
export type QuoteIssue = "empty" | "multiple" | "changed" | "large" | "protected"
export type CodeQuote = Readonly<QuoteScope & {
  path: string
  revision: string
  draft: boolean
  range: EditorSelection
  lastLine: number
  text: string
}>
export type SelectionResult = { error: QuoteIssue } | { quote: CodeQuote }
export const QUOTE_LINES = 120
export const QUOTE_CHARS = 12000

export function quoteBelongs(quote: QuoteScope, scope?: QuoteScope | null): scope is QuoteScope {
  return !!scope?.chatId && !!scope.userId && !!scope.projectId && quote.userId === scope.userId &&
    quote.chatId === scope.chatId && quote.projectId === scope.projectId
}

export function readQuote(scope: QuoteScope, file: {
  path: string; revision: string; draft: boolean; source: string
}, selection: SelectionRead): SelectionResult {
  if (selection === "multiple") return { error: "multiple" }
  if (!selection || !selection.text.trim()) return { error: "empty" }
  if (!scope.userId || !scope.chatId || !scope.projectId || !/^[a-f0-9]{64}$/.test(file.revision)) return { error: "changed" }
  if (!isEditorPath(file.path) || !stableExcerptText(file.path) || !safeDraftText(file.path) ||
    /(?:^|\/)(?:\.env(?:\.|$)|\.npmrc$|\.netrc$|\.pypirc$|credentials(?:\.|$)|secrets?(?:[./]|$))/i.test(file.path)) {
    return { error: "protected" }
  }
  const { startLineNumber: start, endLineNumber: end, startColumn: from, endColumn: to } = selection.range
  if (![start, end, from, to].every(n => Number.isSafeInteger(n) && n >= 1) ||
    end < start || (end === start && to <= from)) return { error: "changed" }

  // Monaco uses 1-based UTF-16 column offsets. View changes may strip the
  // initial BOM and unify line endings, but must not change the selection.
  const lastLine = end > start && to === 1 ? end - 1 : end
  if (lastLine - start + 1 > QUOTE_LINES || selection.text.length > QUOTE_CHARS + QUOTE_LINES) return { error: "large" }
  const lines = file.source.replace(/^\uFEFF/, "").split(/\r\n?|\n/)
  if (end > lines.length || from > lines[start - 1].length + 1 || to > lines[end - 1].length + 1) return { error: "changed" }
  const rows = lines.slice(start - 1, end)
  const context = rows.slice(0, lastLine - start + 1).join("\n")
  rows[rows.length - 1] = rows[rows.length - 1].slice(0, to - 1)
  rows[0] = rows[0].slice(from - 1)
  const text = rows.join("\n")
  if (selection.text.replace(/\r\n?/g, "\n") !== text) return { error: "changed" }
  if (text.length > QUOTE_CHARS) return { error: "large" }
  // Check complete lines too. Selecting just the right-hand side of a
  // known assignment must not bypass the local draft filter.
  if (!stableExcerptText(text) || !safeDraftText(context) || !safeDraftText(text)) return { error: "protected" }
  return { quote: Object.freeze({
    userId: scope.userId, chatId: scope.chatId, projectId: scope.projectId, path: file.path,
    revision: file.revision, draft: file.draft, range: Object.freeze({ ...selection.range }), lastLine, text,
  }) }
}

export function quoteLocation(quote: CodeQuote) {
  const first = quote.range.startLineNumber
  return quote.path + ":" + first + (quote.lastLine === first ? "" : "–" + quote.lastLine)
}


export type QuoteLabels = Readonly<{ instruction: string; saved: string; local: string }>

/** Assemble only at explicit submission. Never add file data to composer
 * autocomplete, saved draft text, media routing or app mentions. */
export function quoteQuestion(quote: CodeQuote, question: string, labels: QuoteLabels) {
  const ask = question.trim()
  if (!ask || ask.length > 8000 || !stableExcerptText(ask)) return null
  // File names and code are displayed as literals. Neither a markdown
  // delimiter in a comment nor a second fenced example may end the block.
  let width = 3
  for (const match of (quote.path + "\n" + quote.text).matchAll(/`+/g)) width = Math.max(width, match[0].length + 1)
  const fence = "`".repeat(width)
  const location = quoteLocation(quote)
  const source = quote.draft ? labels.local : labels.saved
  return [ask, labels.instruction, source + " " + fence + " " + location + " " + fence,
    fence + "\n" + quote.text + (quote.text.endsWith("\n") ? "" : "\n") + fence].join("\n\n")
}

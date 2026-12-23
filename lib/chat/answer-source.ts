import { browserSourceAddress } from "./browser-reader"
import { withheldSourceLinks } from "./reader-sources"
import { MAX_CHARS } from "../documents/model"
import { stripNonCopyableArtifactBlocks } from "../rich-clipboard"

export type AnswerLink = Readonly<{ n: number; url: string; partial: boolean }>
export type AnswerSource = Readonly<{ text: string; sources: readonly AnswerLink[] }>

/** Take a local snapshot of the rendered answer. A completed task can still
 * have its renderer envelope AFTER the text, and an interrupted one may have
 * an unfinished envelope. Never pass the message, activities or memory along. */
export function answerSource(body: string, sources: readonly unknown[] = []): AnswerSource | null {
  if (!body || body.length > MAX_CHARS) return null
  const text = stripNonCopyableArtifactBlocks(body).replace(/<artifact\b[\s\S]*$/i, "").trim()
  if (!text || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|[\ud800-\udfff]/u.test(text)) return null

  // Export links only on request. Preserve the reader's citation numbers
  // across unavailable sources. Titles and snippets are external input.
  const links: AnswerLink[] = []
  const seen = new Set<string>()
  const numbered = new Set<string>()
  const snapshot = sources.slice(0, 100)
  const withheld = withheldSourceLinks(snapshot)
  for (const [i, raw] of snapshot.entries()) {
    if (!raw || typeof raw !== "object" || !("url" in raw) || typeof raw.url !== "string") continue
    // Discovery may list more results than the answer context contains.
    // Keep their original positions and support history predating the flag.
    if ("contextIncluded" in raw && raw.contextIncluded === false) continue
    const url = withheld.has(i) ? "" : browserSourceAddress(raw.url)
    if (url === null) continue
    const id = "readerIndex" in raw ? raw.readerIndex : null
    const indexed = typeof id === "number" && Number.isSafeInteger(id) && id >= 1 && id <= 100
    const n = indexed ? id : i + 1
    // The reader strips query parameters. Two distinct pages may have
    // the same display URL but still need separate citation numbers.
    if (indexed || !url ? numbered.has(n + ":" + url) : seen.has(url)) continue
    numbered.add(n + ":" + url)
    seen.add(url)
    links.push({ n, url, partial: "truncated" in raw && raw.truncated === true })
  }
  return { text, sources: links }
}

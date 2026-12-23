import { describe, expect, it } from "vitest"
import { MAX_CHAT_INPUT_CHARS } from "@/lib/chat-input-normalize"
import { buildReaderDraft, readSourceLines, toggleSource, readerCoverage, withheldSourceLinks } from "@/lib/chat/reader-sources"

const urls = ["https://uno.example.org/costa_(Perú)?tag=es", "https://dos.example.org/sol!", "https://tres.example.org/", "https://cuatro.example.org/"]
const copy = { one: "Analiza la fuente", many: "Compara las fuentes", label: "Fuente" }
const site = (url: string) => ({ url, title: "Texto ajeno", domain: "otro.example.org" })

describe("reading list", () => {
  it("keeps an exact source but detects every duplicate of legacy ambiguous reader references", () => {
    const url = "https://example.org/study"
    const list = [
      { url, readerIndex: 1 }, { url: url + "#a", readerIndex: 1 }, { url, readerIndex: 2 },
      { url: url + "?year=2025", readerIndex: 3 }, { url: url + "?year=2026", readerIndex: 4 },
      { url, urlWithheld: true }, null, { url, readerIndex: "2" },
    ]
    expect(withheldSourceLinks(list)).toEqual(new Set([0, 1, 2, 5]))
    expect(withheldSourceLinks(list.slice(0, 2))).toEqual(new Set())
    expect(withheldSourceLinks([{ url }, { url }])).toEqual(new Set())
  })

  it("keeps up to three independent public pages, without mutating the previous list", () => {
    const one = toggleSource([], site(urls[0]))
    expect(one[0].url).toBe(new URL(urls[0]).href)
    expect(one[0].domain).toBe("uno.example.org")
    expect(toggleSource(one, site(urls[0] + "#top"))).toEqual([])
    expect(toggleSource(one, site("https://docs.example.org/?token=fixture"))).toBe(one)
    const full = urls.slice(1).reduce((list, url) => toggleSource(list, site(url)), one)
    expect(full).toHaveLength(3)
    expect(one).toHaveLength(1)
    expect(toggleSource(full, site(urls[3]))).toBe(full)
    const removed = toggleSource(full, site(urls[1]))
    expect(removed.map(i => i.url)).toEqual([new URL(urls[0]).href, urls[2]])
  })

  it("appends exact links, preserves a custom draft and omits remote page titles and instructions", () => {
    const draft = "¿Qué cambió?   \nSource " + new URL(urls[0]).href
    const expected = { text: draft + "\nFuente " + urls[1] }
    expect(buildReaderDraft(draft, [urls[0] + "#otro", urls[1]], copy)).toEqual(expected)
    expect(buildReaderDraft(expected.text, [urls[1]], copy)).toEqual(expected)
    expect(buildReaderDraft("", [urls[2]], copy)).toEqual({ text: copy.one + "\nFuente " + urls[2] })
    expect(buildReaderDraft("", [urls[1], urls[2]], copy)).toEqual({
      text: copy.many + "\nFuente " + urls[1] + "\nFuente " + urls[2],
    })
    expect(readSourceLines("Fuente oral https://x.example.org")).toEqual([])
    expect(readSourceLines(expected.text)).toEqual([new URL(urls[0]).href, urls[1]])
  })

  it("never silently drops a URL, cuts off an address or accepts non-public input", () => {
    expect(buildReaderDraft("", [], copy)).toEqual({ error: "invalid" })
    expect(buildReaderDraft("", [urls[1], "http://localhost/"], copy)).toEqual({ error: "invalid" })
    expect(buildReaderDraft("Fuente " + urls[3], urls.slice(0, 3), copy)).toEqual({ error: "limit" })
    expect(buildReaderDraft("x".repeat(MAX_CHAT_INPUT_CHARS - 1), [urls[1]], copy)).toEqual({ error: "length" })
  })

  it("does not let malformed metadata manufacture coverage or hide missing sources", () => {
    const c = { requested: 3, fetched: 2, partial: 1, skipped: 0 }
    expect(readerCoverage(c, 2)).toEqual(c)
    expect(readerCoverage({ ...c, fetched: 0, partial: 0, skipped: 1 }, 0)).toBeTruthy()
    for (const candidate of [undefined, null, "read", {}, { ...c, requested: 0 }, { ...c, skipped: 3 },
      { ...c, partial: -1 }, { ...c, partial: 3 }, { ...c, fetched: 1.5 }, { ...c, fetched: 3 }]) {
      expect(readerCoverage(candidate, 2)).toBeNull()
    }
  })
})

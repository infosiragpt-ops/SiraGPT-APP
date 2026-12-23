import { describe, expect, it } from "vitest"
import {
  initialHistory, parseReaderAddress, publicLink, readerError, recordNavigation,
  readerSite, readWithFilters, sameReaderRequest, validateSearchResults,
  type ReaderEntry,
} from "@/lib/chat/browser-reader"

function entry(value: string): ReaderEntry {
  return { request: { kind: "search", value }, data: { kind: "search", query: value, results: [] } }
}

describe("public reader", () => {
  it("distinguishes page addresses, domain filters, relative links and ordinary queries", () => {
    expect(parseReaderAddress(" docs.example.org/a?b=2#fragment ")).toEqual({ kind: "page", value: "https://docs.example.org/a?b=2" })
    for (const value of ["¿Cómo funciona el mar?", "site:example.org océanos", "temperatura 23.5 °C", "filetype:pdf energía solar"]) {
      expect(parseReaderAddress(value)).toEqual({ kind: "search", value })
    }
    expect(publicLink("../b#article", "https://docs.example.org/a/guide")).toBe("https://docs.example.org/b")
    expect(publicLink("/index", "http://localhost")).toBeNull()
  })

  it("never reinterprets invalid URLs or credentials as queries for the interactive browser", () => {
    for (const value of [
      "x", "a".repeat(401), "ftp://host.test/doc", "data:text/html,hi", "javascript:alert(1)", "file:///private",
      "http://localhost:5000", "172.16.0.1", "[::1]", "https://127.1", "https://intranet.local", "https://host.internal",
      "https://user:pass@public.example.org", "https://docs.example.org/?apiKey=test", "https://docs.example.org/?code=test",
      "¿localhost?", "ａｐｉ＿ｋｅｙ＝dummy", "dummy＠example．org", "ｈｔｔｐ：／／example．org", "¿１２７．０．０．１?",
      "a\nb", "person@example.org", "ver http://localhost/private", "abrir //interno.test", "abre sitio.test/?token=test",
      "mi token=fixture", "documento https://example.org/?key=fixture", "visita 192.168.0.1", "busca usuario@empresa.test",
    ]) expect(parseReaderAddress(value), value).toBeNull()
  })

  it("caps history, truncates the forward branch and replaces reloads without mutating other tabs", () => {
    let history = initialHistory
    for (let i = 0; i < 24; i++) history = recordNavigation(history, entry(String(i)))
    expect(initialHistory).toEqual({ entries: [], index: -1 })
    expect(history.entries.map(x => x.request.value)).toEqual(Array.from({ length: 20 }, (_, i) => String(i + 4)))
    const reload = recordNavigation({ ...history, index: 2 }, entry("updated"), true)
    expect(reload.entries[2].request.value).toBe("updated")
    expect(history.entries[2].request.value).toBe("6")
    expect(reload.entries[3]).toBe(history.entries[3])
    const branch = recordNavigation(reload, entry("new"))
    expect(branch.index).toBe(3)
    expect(branch.entries.map(x => x.request.value)).toEqual(["4", "5", "updated", "new"])
  })

  it("surfaces a useful failure without exposing arbitrary provider messages", () => {
    for (const [status, key] of [[400, "invalid"], [401, "auth"], [403, "auth"], [415, "unsupported"], [429, "limited"], [504, "timeout"], [502, "failure"]]) {
      expect(readerError({ status, message: "private" })).toBe(key)
    }
    expect(readerError({ name: "TimeoutError" })).toBe("timeout")
  })
})

describe("scoped search", () => {
  it("validates sites and only attaches search filters to queries", () => {
    expect(readerSite("  Docs.example.ORG ")).toBe("docs.example.org")
    expect(readerSite("bücher.example.org")).toBe("xn--bcher-kva.example.org")
    for (const site of ["a..com", "127.1", "localhost", "10.0.0.1", "a.test?a", "user@site.test",
      "a.lan", "host.local", "thing.internal", "site.test/", "example.org:443", "http://site.org",
      "site.test.", "a-.example.org", "x".repeat(64) + ".com"]) expect(readerSite(site), site).toBeNull()
    const scoped = { site: "Docs.example.ORG", freshness: "week" } as const
    expect(readWithFilters("  clima   ayer ", scoped)).toEqual({
      kind: "search", value: "clima   ayer", site: "docs.example.org", freshness: "week",
    })
    expect(readWithFilters("clima", { site: "bad/" })).toBeNull()
    expect(readWithFilters("docs.example.org/uno", scoped)).toEqual({ kind: "page", value: "https://docs.example.org/uno" })
    expect(readWithFilters("clima", {})).toEqual({ kind: "search", value: "clima" })
  })
})

describe("scoped result navigation", () => {
  const base = { kind: "search", value: "clima" } as const
  const request = { ...base, site: "docs.example.org", freshness: "week" } as const
  const from = { title: "Guía", url: "https://docs.example.org/guia", domain: "forged", snippet: "Lectura", date: "ayer" }
  const data = { kind: "search", query: "clima", site: request.site, freshness: request.freshness, results: [from] } as const
  it("creates a distinct history item per host and period, treating repeat submissions as reloads", () => {
    expect(sameReaderRequest(undefined, request)).toBe(false)
    expect(sameReaderRequest(request, { ...request })).toBe(true)
    expect(sameReaderRequest(base, request)).toBe(false)
    expect(sameReaderRequest(request, { ...request, freshness: "year" })).toBe(false)
    expect(sameReaderRequest(request, { ...request, site: "example.org" })).toBe(false)
    expect(sameReaderRequest(base, { ...base, kind: "page" })).toBe(false)
  })
  it("rejects responses for a different query or scope and displays only verified domains and dates", () => {
    const valid = validateSearchResults(request, { ...data, results: [from,
      { ...from, url: "https://docs.example.org/guia#otra" },
      { ...from, url: "https://fake-docs.example.org/guia" },
      { ...from, url: "https://sub.docs.example.org/guia", date: 123 },
      { ...from, url: "https://docs.example.org/guia?token=test" },
      { ...from, url: "http://127.0.0.1" },
      null,
    ] })
    expect(valid?.results.map(row => [row.domain, row.date])).toEqual([
      ["docs.example.org", "ayer"], ["sub.docs.example.org", undefined],
    ])
    expect(validateSearchResults(request, { ...data, site: undefined })).toBeNull()
    expect(validateSearchResults(request, { ...data, freshness: "year" })).toBeNull()
    expect(validateSearchResults(request, { ...data, query: "otro" })).toBeNull()
    expect(validateSearchResults(base, data)).toBeNull()
    expect(validateSearchResults(base, { query: "clima", kind: "search", results: [] })).toEqual({
      query: "clima", kind: "search", results: [],
    })
  })
})

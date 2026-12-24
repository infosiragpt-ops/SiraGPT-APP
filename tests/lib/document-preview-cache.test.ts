import { afterEach, describe, expect, it } from "vitest"
import { invalidateAuthSession } from "@/lib/authenticated-fetch"
import { PreviewCache, previewIdentity, previewSessions } from "@/lib/documents/preview-cache"

afterEach(() => {
  invalidateAuthSession()
  localStorage.removeItem("auth-token")
})

describe("private document cache", () => {
  it("distinguishes files with the exact same file metadata and separate generated versions", () => {
    const file = (x: string) => new File([x], "Tesis.pdf", { lastModified: 10 })
    const a = file("a")
    const b = file("b")
    expect(previewIdentity({ file: a })).toBe(previewIdentity({ file: a }))
    expect(previewIdentity({ file: a, id: "temp-1" })).not.toBe(previewIdentity({ file: b, id: "temp-1" }))
    expect(previewIdentity({ id: "raw" })).not.toBe(previewIdentity({ id: "raw", artifactId: "123abc" }))
    expect(previewIdentity({ id: "raw", artifactId: "123abc" })).not.toBe(previewIdentity({ id: "raw", artifactId: "456def" }))
  })

  it("expires old entries by count and byte size and never retains invalid or oversized replacements", () => {
    const c = new PreviewCache<string>(8, 3)
    c.set("one", "A", 3)
    c.set("two", "B", 3)
    expect(c.get("one")).toBe("A")
    c.set("three", "C", 3)
    expect(c.get("two")).toBeUndefined()
    c.set("zero", "D", 0)
    c.set("more", "E", 1)
    expect(c.get("one")).toBeUndefined()
    c.set("new", "X", 1000000)
    expect(c.get("new")).toBeUndefined()
    expect(c.get("three")).toBe("C")
    for (const invalid of [9, -1, NaN, Infinity]) {
      c.set("three", "C", 3)
      c.set("three", "bad", invalid)
      expect(c.get("three")).toBeUndefined()
    }
    c.set("max", "all", 8)
    expect(c.get("max")).toBe("all")
    expect(c.get("more")).toBeUndefined()
  })

  it.each(["logout", "replacement"])("invalidates raw content, PDF and work in progress on %s", change => {
    const scopes = previewSessions<string>()
    const a = scopes()
    expect(scopes()).toBe(a)
    a.contentCache.set("file", { text: "draft" }, 10)
    a.convertedPdfCache.set("file", "pdf", 3)
    a.convertedPdfPromiseCache.set("file", Promise.resolve("pdf"))
    if (change === "logout") {
      invalidateAuthSession()
      expect(a.signal.aborted).toBe(true)
    } else localStorage.setItem("auth-token", "session-b-test")
    const b = scopes()
    expect(b).not.toBe(a)
    expect(a.signal.aborted).toBe(true)
    expect(a.contentCache.get("file")).toBeUndefined()
    expect(a.convertedPdfCache.get("file")).toBeUndefined()
    expect(a.convertedPdfPromiseCache.size).toBe(0)
    expect(() => a.check()).toThrow()
    b.convertedPdfPromiseCache.set("file", Promise.resolve("version-b"))
    a.convertedPdfPromiseCache.delete("file")
    expect(b.convertedPdfPromiseCache.has("file")).toBe(true)
    expect(() => b.check()).not.toThrow()
  })
})

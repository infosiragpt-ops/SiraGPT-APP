import { readFileSync } from "node:fs"
import { cleanup, renderHook, waitFor } from "@testing-library/react"
import { afterEach, describe, expect, it } from "vitest"
import { useShikiHighlight } from "@/lib/use-shiki-highlight"

const importsIn = (path: string) => Array.from(
  readFileSync(path, "utf8").matchAll(/import\(\s*["']([^"']+)["']\s*\)/g),
  match => match[1],
)

describe("lazy viewer dependencies", () => {
  afterEach(cleanup)

  it("shares one lazy Mammoth entry across all Word preview paths", () => {
    for (const path of ["components/document-preview.tsx", "components/viewers/UnifiedDocumentViewer.tsx", "lib/document-first-page.ts"]) {
      const entries = importsIn(path).filter(name => name.startsWith("mammoth"))
      expect([...new Set(entries)], path).toEqual(["mammoth"])
    }
  })

  it("converts a synthetic Word heading and formatted text through the shared package", async () => {
    // In Node the public entry reads Buffer. Its browser map reads ArrayBuffer.
    const [{ default: Zip }, mammoth] = await Promise.all([import("jszip"), import("mammoth")])
    const zip = new Zip()
    const ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
    zip.file("word/styles.xml", `<w:styles xmlns:w="${ns}"><w:style w:type="paragraph" w:styleId="TitleQA">
      <w:name w:val="Heading 1"/></w:style></w:styles>`)
    zip.file("word/document.xml", `<w:document xmlns:w="${ns}"><w:body>
      <w:p><w:pPr><w:pStyle w:val="TitleQA"/></w:pPr><w:r><w:t>Edición</w:t></w:r></w:p>
      <w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Copia &amp; original</w:t></w:r></w:p>
    </w:body></w:document>`)
    const buffer = await zip.generateAsync({ type: "nodebuffer" })
    const result = await mammoth.convertToHtml({ buffer }, { styleMap: ["p[style-name='Heading 1'] => h1:fresh"] })
    expect(result.value).toBe("<h1>Edición</h1><p><strong>Copia &amp; original</strong></p>")
  })

  it("keeps Shiki's full language registry and original WASM engine without bundling unused themes", () => {
    const entries = importsIn("lib/use-shiki-highlight.ts")
    expect(entries).toEqual(expect.arrayContaining(["shiki/core", "shiki/langs", "shiki/engine/oniguruma", "shiki/wasm"]))
    expect(entries.some(name => ["shiki", "shiki/bundle/full", "shiki/themes"].includes(name))).toBe(false)
    expect(entries.filter(name => name.startsWith("@shikijs/themes/")).sort()).toEqual([
      "@shikijs/themes/github-light", "@shikijs/themes/one-dark-pro",
    ])
  })

  it("leaves the two heaviest grammars out of the page, and shows that code all the same", async () => {
    const config = readFileSync("next.config.mjs", "utf8")
    const { codeToHtml } = await import("shiki")
    for (const [lang, instead, code] of [["emacs-lisp", "lisp", "(defun hola () (message \"hola\"))"], ["wolfram", "text", "f[x_] := x^2"]]) {
      expect(config).toContain(`'@shikijs/langs/${lang}': false`)
      const view = renderHook(() => useShikiHighlight(code, lang, "one-dark-pro"))
      const expected = await codeToHtml(code, { lang: instead, theme: "one-dark-pro" })
      await waitFor(() => expect(view.result.current).toEqual(expected), { timeout: 5000 })
    }
  }, 15_000)

  it.each([
    ["ts", "one-dark-pro", "const n: number = 3"],
    ["python", "github-light", "print('<dato>')"],
    ["fortran-free-form", "one-dark-pro", "program demo\nend program demo"],
    ["html", "github-light", '<script>const email = "demo"</script>'],
    ["unknown-grammar", "one-dark-pro", "<plain>"],
  ])("preserves highlighted HTML for %s in %s", async (lang, theme, code) => {
    // Compare against the previous full entry, including aliases and plain text.
    const { codeToHtml } = await import("shiki")
    const expected = await codeToHtml(code, { lang: lang === "unknown-grammar" ? "text" : lang, theme })
    const view = renderHook(() => useShikiHighlight(code, lang, theme))
    await waitFor(() => expect(view.result.current).toEqual(expected), { timeout: 5000 })
  }, 10_000)
})

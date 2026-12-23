import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { resolve } from "node:path"

const read = (path: string) => readFileSync(resolve(path), "utf8")
const localFonts = createRequire(resolve("package.json"))("./scripts/local-spreadsheet-fonts.cjs") as (css: string) => string

describe("local workspace styles", () => {
  it("keeps the spreadsheet theme with the lazy connector", () => {
    assert.doesNotMatch(read("app/globals.css"), /@import[^;]*@syncfusion/)
    assert.match(read("components/ExcelConnector.tsx"), /import '@syncfusion\/ej2-spreadsheet\/styles\/tailwind\.css'/)
    assert.match(read("next.config.mjs"), /local-spreadsheet-fonts\.cjs/)
  })

  it("drops only the remote Inter CSS import, retaining local icons, imports and rules", () => {
    const local = '@import url("custom.css");@font-face{font-family:x;src:url(data:font/woff;base64,dGVzdA==)}.e-cell{display:block}'
    const remote = '@import url("https://fonts.googleapis.com/css2?family=Inter:wght@400;600&display=swap");'
    assert.equal(localFonts(remote + local + remote), local)
    assert.equal(localFonts(local), local)
    assert.doesNotMatch(read("components/code-preview.tsx"), /fonts\.googleapis\.com|fonts\.gstatic\.com/)
  })
})

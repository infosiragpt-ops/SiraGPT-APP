import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import path from "node:path"
import { test } from "node:test"

const { adapt } = require(path.resolve("backend/scripts/selector-dom-adapter.cjs"))

// Simulate domutils 4's removal of isTag even on a workstation with v3.
// Only the temporary selector copies change. Other imports use the regular tree.
test("the two selector adapters are complete, reproducible and local to their consumers", () => {
  const temp = mkdtempSync(path.resolve(".test-dom-"))
  const modules = path.join(temp, "node_modules")
  try {
    for (const name of ["domhandler", "cheerio-select", "css-select"]) {
      cpSync(path.resolve("node_modules", name), path.join(modules, name), { recursive: true })
    }
    const tree = path.join(modules, "domutils")
    mkdirSync(tree)
    writeFileSync(path.join(tree, "package.json"), JSON.stringify({ name: "domutils", version: "4.1.2", type: "module" }))
    const utils = require("domutils")
    const names = Object.keys(utils).filter(name => name !== "isTag" && /^[a-zA-Z]\w*$/.test(name))
    writeFileSync(path.join(tree, "index.js"),
      'import { createRequire } from "node:module";\n' +
      'const tree = createRequire(import.meta.url)(' + JSON.stringify(require.resolve("domutils")) + ');\n' +
      'export const { ' + names.join(", ") + ' } = tree;\n')

    const esm = path.join(modules, "css-select/lib/esm/index.js")
    const original = readFileSync(esm, "utf8")
    const cjs = path.join(modules, "cheerio-select/lib/index.js")
    const untouched = readFileSync(cjs, "utf8")
    writeFileSync(esm, original + "\n")
    assert.throws(() => adapt(temp), /Unexpected selector input/)
    assert.equal(readFileSync(cjs, "utf8"), untouched, "does not apply part of an incompatible set")
    writeFileSync(esm, original)
    assert.ok([0, 4].includes(adapt(temp)))
    assert.equal(adapt(temp), 0)
    assert.equal(adapt(temp, true), 0)
    for (const mode of ["commonjs", "module"]) {
      const load = mode === "commonjs" ? "require" : "await import"
      const program = [
        'const dom = ' + load + '("domutils");',
        'const css = ' + load + '("css-select");',
        'const select = ' + load + '("cheerio-select");',
        'const { Element, Text } = ' + load + '("domhandler");',
        'if (dom.isTag !== undefined) throw Error("unexpected global change");',
        'const cell = new Element("td", { id: "A1" }, [new Text("Sol")]);',
        'const row = new Element("tr", {}, [cell]); cell.parent = row;',
        'if (css.selectOne("tr > td#A1", [row]) !== cell) throw Error("wrong CSS result");',
        'if (select.select("tr > td#A1", [row])[0] !== cell) throw Error("wrong Cheerio result");',
      ].join("\n")
      execFileSync(process.execPath, ["--input-type=" + mode, "-e", program], { cwd: temp, stdio: "pipe" })
    }
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
})

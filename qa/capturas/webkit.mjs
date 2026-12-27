// The engine of the call inside the engine of Safari. Temporary branch: never merged.
import { webkit, chromium } from "@playwright/test"
import { createServer } from "node:http"
import { readFileSync } from "node:fs"
import { rolldown } from "rolldown"
const bundle = await rolldown({ input: "qa/capturas/entry.ts", resolve: { alias: { "@": process.cwd() } } })
await bundle.write({ file: "/tmp/entry.js", format: "iife" })
const html = `<!doctype html><button id=go>go</button><script src=/entry.js></script>`
const server = createServer((req, res) => {
  if (req.url === "/entry.js") { res.setHeader("content-type", "text/javascript"); return res.end(readFileSync("/tmp/entry.js")) }
  res.setHeader("content-type", "text/html"); res.end(html)
}).listen(4010)
for (const [name, engine] of [["webkit", webkit], ["chromium", chromium]]) {
  const browser = await engine.launch(name === "chromium" ? { args: ["--autoplay-policy=user-gesture-required"] } : {})
  const page = await browser.newPage()
  page.on("console", m => console.log(`-- ${name} ${m.text()}`)); page.on("pageerror", e => console.log(`!! ${name} ${e}`))
  await page.goto("http://localhost:4010/")
  await page.click("#go")
  await page.waitForTimeout(16000)
  await browser.close()
}
server.close(); process.exit(0)

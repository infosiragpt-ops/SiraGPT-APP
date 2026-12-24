import { expect, test, type Locator } from "@playwright/test"
import { execFile } from "node:child_process"
import { writeFile } from "node:fs/promises"
import { promisify } from "node:util"
import { download, launch } from "./helpers/document-studio"

const wideId = "90071992547409931111"
const same = "Pendiente"
const body = {
  version: 1, type: "doc", content: [
    { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Revisión del piloto" }] },
    { type: "paragraph", content: [
      { type: "text", text: same },
      { type: "mention", attrs: { id: "synthetic-person", text: "Nombre privado" } },
      { type: "text", text: same, marks: [
        { type: "strong" }, { type: "link", attrs: { href: "https://example.invalid/sin-abrir" } },
      ] },
    ] },
    { type: "panel", attrs: { panelType: "info" }, content: [
      { type: "paragraph", content: [{ type: "text", text: "Incluir las observaciones del taller." }] },
    ] },
  ],
}
const jira = '{"id":' + wideId + ',"fields":{"summary":"Informe del equipo","description":' +
  JSON.stringify(body) + ',"customfield_123":{"text":"Pendiente"}}}\n'
const confluence = '{"id":' + wideId + ',"type":"page","title":"Guía de revisión","body":{"atlas_doc_format":' +
  JSON.stringify({ representation: "atlas_doc_format", value: JSON.stringify(body, null, 2) }).replaceAll("/", "\\/") +
  ',"storage":{"representation":"storage","value":"<p>Pendiente</p>"}}}\n'
const json = (name: string, text: string) => ({ name: name + ".json", mimeType: "application/json", buffer: Buffer.from(text) })
const overflow = async (box: Locator) => {
  expect(await box.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
}

for (const width of [1366, 320]) {
  test("prepare an Atlassian document from plain text, revise its table and reuse the JSON at " + width, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width === 320 ? 700 : 854 })
    const { dialog, uploads, calls, sent, errors } = await launch(page)
    await dialog.getByRole("button", { name: "Documento de Atlassian" }).click()
    await expect(dialog.getByTestId("atlas-toggle")).toBeChecked()
    await dialog.getByTestId("studio-name").fill("Piloto")
    await dialog.getByRole("button", { name: "Ver contenido" }).click()
    await expect(dialog.getByTestId("document-preview-content").getByRole("cell", { name: "18" })).toHaveCount(1)
    await expect(dialog.getByTestId("studio-attach")).toHaveCount(0)
    const created = await download(page)
    expect(created.name).toBe("Piloto.json")
    const doc = JSON.parse(created.buffer.toString())
    expect(doc).toMatchObject({ type: "doc", version: 1 })
    expect(doc.content.map((node: { type: string }) => node.type)).toEqual([
      "heading", "paragraph", "heading", "table", "heading", "bulletList",
    ])
    await dialog.getByTestId("studio-refine").click()
    await dialog.locator('[data-block-index="6"]').click()
    const revision = dialog.getByTestId("studio-revision")
    await expect(revision).toHaveValue("18")
    await revision.fill("019")
    await revision.blur()
    const next = await download(page)
    expect(next.buffer.toString()).toBe(created.buffer.toString().replace('"text":"18"', '"text":"019"'))
    await dialog.getByTestId("studio-picker").setInputFiles(next)
    await dialog.locator('[data-block-index="6"]').click()
    await expect(revision).toHaveValue("019")
    await overflow(dialog)
    await writeFile(info.outputPath("Piloto.json"), created.buffer)
    await writeFile(info.outputPath("Piloto-v2.json"), next.buffer)
    expect(uploads).toEqual([])
    expect(sent("/ai/generate")).toEqual([])
    expect(JSON.stringify(calls)).not.toContain("Indicadores")
    expect(errors).toEqual([])
  })

  test("change a single marked phrase without touching Jira or Confluence metadata at " + width, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width === 320 ? 700 : 854 })
    const { dialog, errors, uploads, calls, sent } = await launch(page, true)
    const network: string[] = []
    page.on("request", req => { if (req.url().includes("example.invalid")) network.push(req.url()) })
    const pick = dialog.getByTestId("studio-picker")
    const revision = dialog.getByTestId("studio-revision")
    const context = dialog.getByTestId("atlas-context")
    for (const [name, sample] of [["Jira", jira], ["Confluence", confluence]]) {
      const original = json(name, sample)
      await pick.setInputFiles(original)
      await expect(context).toContainText(name)
      await dialog.locator('[data-block-index="2"]').click()
      await expect(context).toContainText("Mención")
      await expect(context.locator("a")).toHaveCount(0)
      await expect(context).not.toContainText("Nombre privado")
      await dialog.getByTestId("atlas-part-3").click()
      await expect(context).toContainText("Enlace")
      await expect(context).toContainText("Negrita")
      await expect(revision).toHaveValue(same)
      await expect(dialog.getByTestId("studio-attach")).toHaveCount(0)
      await revision.fill("Confirmado")
      await revision.blur()
      await dialog.getByRole("button", { name: "Deshacer", exact: true }).click()
      await expect(revision).toHaveValue(same)
      await dialog.getByRole("button", { name: "Rehacer", exact: true }).click()
      await expect(revision).toHaveValue("Confirmado")
      await expect(dialog.getByTestId("atlas-part-2")).toHaveText(same)
      await overflow(dialog)
      await overflow(context)
      await context.evaluate(el => el.scrollIntoView({ block: "center" }))
      await page.screenshot({ path: info.outputPath("atlas-" + name + "-" + width + ".png"), animations: "disabled" })
      const corrected = await download(page)
      const at = sample.indexOf(same, sample.indexOf(same) + same.length)
      expect(corrected.buffer.toString()).toBe(sample.slice(0, at) + "Confirmado" + sample.slice(at + same.length))
      const first = info.outputPath(name + ".json"), second = info.outputPath(name + "-v2.json")
      await writeFile(first, original.buffer)
      await writeFile(second, corrected.buffer)
      if (process.env.SIRA_TEST_LIBREOFFICE === "1") await promisify(execFile)("python3", ["-IB", "-c", `
import json,sys,pathlib
source,copy=(pathlib.Path(p).read_bytes() for p in sys.argv[1:])
a,b=map(json.loads,(source,copy))
assert a['id'] == b['id'] == 90071992547409931111
def doc(row):
    if 'fields' in row: return row['fields']['description']
    return json.loads(row['body']['atlas_doc_format']['value'])
before=doc(a)
part=before['content'][1]['content']
assert part[0]['text'] == part[2]['text'] == 'Pendiente'
assert part[1]['attrs']['id'] == 'synthetic-person'
assert part[2]['marks'][1]['attrs']['href'] == 'https://example.invalid/sin-abrir'
part[2]['text'] = 'Confirmado'
assert before == doc(b)
assert copy.replace(b'Confirmado',b'Pendiente') == source
`, first, second], { env: { NODE_ENV: "test", PATH: process.env.PATH, HOME: info.outputDir, LANG: "C.UTF-8" }, timeout: 20_000 })
      await pick.setInputFiles(corrected)
      await expect(dialog.getByTestId("studio-revision")).toHaveValue(name === "Jira" ? "Informe del equipo" : "Guía de revisión")
      await dialog.locator('[data-block-index="3"]').click()
      await expect(revision).toHaveValue("Confirmado")
      await expect(context).toContainText("Enlace")
    }
    expect(uploads).toEqual([])
    expect(sent("/ai/generate")).toEqual([])
    expect(JSON.stringify(calls)).not.toContain("synthetic-person")
    expect(network).toEqual([])
    expect(errors).toEqual([])
  })
}

import { test, expect, type TestInfo } from "@playwright/test"
import { execFileSync } from "node:child_process"
import JSZip from "jszip"
import { checkSlideChat } from "./helpers/document-edit-chat"

test.describe.configure({ timeout: 105000 })
test.use({ locale: "es-PE", serviceWorkers: "block" })

async function verifyNotes(source: Buffer, copy: Buffer, info: TestInfo, append: boolean) {
  const before = await JSZip.loadAsync(source, { checkCRC32: true })
  const after = await JSZip.loadAsync(copy, { checkCRC32: true })
  const target = "ppt/notesSlides/notesSlide3.xml"
  const files = (zip: JSZip) => Object.keys(zip.files).filter(name => !zip.files[name].dir).sort()
  expect(files(after)).toEqual(files(before))
  for (const name of files(before)) {
    if (name === target) continue
    const original = await before.file(name)!.async("nodebuffer")
    expect((await after.file(name)!.async("nodebuffer")).equals(original), name).toBe(true)
  }
  const text = (xml: string) => Array.from(xml.matchAll(/<a:r>[\s\S]*?<a:t>([^<]*)<\/a:t><\/a:r>/g), match => match[1])
  const initial = "Nota 3: Lima / Lima."
  const message = append ? "Contar una anécdota" : "Pedir ejemplos"
  const expected = append ? [initial, message] : [message]
  expect(text(await before.file(target)!.async("string"))).toEqual([initial])
  expect(text(await after.file(target)!.async("string"))).toEqual(expected)
  if (process.env.SIRA_TEST_LIBREOFFICE !== "1") return
  execFileSync("python3", ["-I", "-B", "-c", `import collections.abc, io, sys
from pptx import Presentation
p = Presentation(io.BytesIO(sys.stdin.buffer.read()))
assert len(p.slides) == 3
for i,s in enumerate(p.slides,1):
    assert s.shapes[0].text == 'Antes: Lima · Lima · Lima. Después.'
    assert s.has_notes_slide
    expected = sys.argv[1] if i==3 else 'Nota '+str(i)+': Lima / Lima.'
    assert s.notes_slide.notes_text_frame.text == expected`, expected.join("\n")],
  { input: copy, timeout: 18000, env: { NODE_ENV: "test", PATH: process.env.PATH, HOME: info.outputPath("home"), LANG: "C.UTF-8" } })
}

for (const width of [1366, 390]) test("PowerPoint speaker notes from chat reach the right slide at " + width, async ({ page, request }, info) => {
  const mobile = width === 390
  const instruction = mobile
    ? "Añade «Contar una anécdota» a las notas del presentador de la diapositiva 3."
    : "En la diapositiva 3, reemplaza las notas del presentador por «Pedir ejemplos»."
  await checkSlideChat(page, request, info, width, {
    instruction,
    userText: "notas del presentador",
    confirmation: /Actualicé las notas del presentador/i,
    activity: "Actualizando las notas del presentador",
    privateText: /Lima|Pedir ejemplos|Contar una anécdota|Ciudades\.pptx/,
    screenshot: "notes-chat-",
    verify: (source, copy, ctx) => verifyNotes(source, copy, ctx, mobile),
  })
})

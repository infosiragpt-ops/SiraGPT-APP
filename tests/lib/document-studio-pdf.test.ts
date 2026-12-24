import { describe, it, expect } from "vitest"
import { PDFDocument, PDFName, PDFHexString, degrees } from "pdf-lib"
import { choiceBytes, choiceFixture, cities, regions } from "../fixtures/pdf-choices"
import { replaceMatches } from "@/lib/documents/replacements"
import { editPage, orderedPages, validatePages } from "@/lib/documents/pdf-layout"
import { editReview, freshReview, revision } from "@/lib/documents/history"
import { editPdf, createPdf } from "@/lib/documents/pdf"
import { createDocument, openDocument, resultFile } from "@/lib/documents/studio"

async function buffer(blob: Blob) {
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(blob)
  })
}
async function sample() {
  const pdf = await PDFDocument.create()
  const page = pdf.addPage([360, 420])
  const form = pdf.getForm()
  const city = form.createTextField("Ciudad")
  city.addToPage(page, { x: 20, y: 350, width: 200, height: 30 })
  city.setMaxLength(16)
  city.setText("Lima")
  const locked = form.createTextField("No editable")
  locked.setText("Dato intacto")
  locked.enableReadOnly()
  locked.addToPage(page, { x: 20, y: 290, width: 200, height: 30 })
  const check = form.createCheckBox("Revisado")
  check.addToPage(page, { x: 20, y: 250, width: 25, height: 25 })
  return pdf
}
const sourceBytes = async (pdf: PDFDocument) => new Uint8Array(await pdf.save()).buffer

describe("PDF forms and appendices", () => {
  it("edits only writable fields and appends a note rather than covering original artwork", async () => {
    const source = await sourceBytes(await sample())
    const before = source.slice(0)
    const doc = await editPdf(source)
    expect(doc.blocks.map(b => b.location)).toEqual(["Ciudad", "Revisado", "1"])
    expect(doc.skipped).toBe(1)
    const blob = await doc.save(new Map([[0, "Huánuco"], [1, "TRUE"], [2, "Verificar anexo."]]))
    const next = await PDFDocument.load(await buffer(blob))
    expect(next.getPageCount()).toBe(2)
    expect(next.getPage(0).getSize()).toEqual({ width: 360, height: 420 })
    expect(next.getForm().getTextField("Ciudad").getText()).toBe("Huánuco")
    expect(next.getForm().getTextField("No editable").getText()).toBe("Dato intacto")
    expect(next.getForm().getCheckBox("Revisado").isChecked()).toBe(true)
    expect(source).toEqual(before)
    await expect(doc.save(new Map([[0, "Demasiado largo para este campo"]]))).rejects.toThrow("invalidValue")
    const retry = await PDFDocument.load(await buffer(await doc.save(new Map([[0, "Tacna"]]))))
    expect(retry.getPageCount()).toBe(1)
    expect(retry.getForm().getCheckBox("Revisado").isChecked()).toBe(false)
  })

  it("paginates lengthy content, rejects unsupported glyphs and keeps a PDF file extension", async () => {
    const file = await createDocument("pdf", "# Informe\n" + "Árbol, café, 35 €\n".repeat(140))
    const doc = await PDFDocument.load(await buffer(file))
    expect(doc.getPageCount()).toBeGreaterThan(2)
    expect(resultFile(file, "Resumen", "pdf", true).name).toBe("Resumen-v2.pdf")
    await expect(createPdf("Prueba 🚀")).rejects.toThrow("invalidPdf")
  })

  it("rejects fake PDFs, active actions, signatures and unsupported formats before upload", async () => {
    await expect(editPdf(new Uint8Array([1, 2, 3]).buffer)).rejects.toThrow("invalid")
    for (const name of ["OpenAction", "ByteRange", "XFA", "EmbeddedFiles"]) {
      const pdf = await sample()
      pdf.catalog.set(PDFName.of(name), PDFName.of("Fixture"))
      await expect(editPdf(await sourceBytes(pdf))).rejects.toThrow("unsafe")
    }
    for (const name of ["macros.xlsm", "viejo.doc", "software.exe", "foo.sav", "sin_extension"]) {
      await expect(openDocument(new File(["hello"], name))).rejects.toThrow("unsupported")
    }
  })
})

async function brochure() {
  const source = await PDFDocument.create()
  source.setTitle("Guía de rutas")
  for (let i = 0; i < 3; i++) {
    const page = source.addPage([300 + i * 70, 480 - i * 20])
    page.drawText("Estación " + (i + 1), { x: 32, y: 280, size: 24 })
    if (i === 1) page.setRotation(degrees(90))
  }
  return sourceBytes(source)
}

describe("PDF page layout with stable anchors", () => {
  it("moves original refs, preserves inherited rotation, repositions notes and keeps the source reusable", async () => {
    const bytes = await brochure()
    const before = bytes.slice(0)
    const copy = await editPdf(bytes)
    new Uint8Array(copy.pdf!.previewBytes()).fill(0)
    const info = copy.pdf!
    expect(info.canExtract).toBe(true)
    let review = editReview(freshReview(), copy.blocks, new Map([[0, "Verificar hora"]]))
    review = editPage(review, info, 0, { to: 2 })
    review = editPage(review, info, 2, "left")
    expect(orderedPages(info, review.design.pdfLayout).map(e => [e.page, e.position, e.turns])).toEqual([
      [1, 1, 0], [2, 2, 3], [0, 3, 0],
    ])
    const original = await PDFDocument.load(bytes)
    const changed = await PDFDocument.load(await buffer(await copy.save(review.value, review.design)))
    expect(changed.getTitle()).toBe("Guía de rutas")
    expect(changed.getPages().map(p => p.getWidth())).toEqual([370, 440, 300, 595.28])
    expect(changed.getPages().map(p => p.getRotation().angle)).toEqual([90, 270, 0, 0])
    const refs = original.getPages().map(p => p.ref.toString())
    expect(changed.getPages().slice(0, 3).map(p => p.ref.toString())).toEqual([refs[1], refs[2], refs[0]])
    expect(bytes).toEqual(before)
    review = revision(revision(review, "undo"), "undo")
    expect(review.design.pdfLayout).toBeUndefined()
    expect(review.value.get(0)).toBe("Verificar hora")
    const again = await PDFDocument.load(await buffer(await copy.save(review.value, review.design)))
    expect(again.getPages().map(p => p.getWidth())).toEqual([300, 370, 440, 595.28])
    expect(bytes).toEqual(before)
  })

  it("extracts a new copy, never silently drops an annotation and rejects removing the last page", async () => {
    const copy = await editPdf(await brochure())
    const info = copy.pdf!
    let review = editPage(freshReview(), info, 0, "exclude")
    await expect(copy.save(new Map([[0, "Conservar nota"]]), review.design)).rejects.toThrow("protected")
    review = editPage(review, info, 2, "exclude")
    expect(() => editPage(review, info, 1, "exclude")).toThrow("noContent")
    review = editPage(review, info, 1, "right")
    const single = await PDFDocument.load(await buffer(await copy.save(review.value, review.design)))
    expect(single.getPageCount()).toBe(1)
    expect(single.getPage(0).getWidth()).toBe(370)
    expect(single.getPage(0).getRotation().angle).toBe(180)
    expect(single.getTitle()).toBeUndefined()
    const undo = revision(review, "undo")
    expect(revision(undo, "redo").design).toBe(review.design)
    await expect(copy.save(new Map(), freshReview().design)).rejects.toThrow("noContent")
  })

  it("reorders form pages without replacing the page referenced by the text widget, and forbids extraction", async () => {
    const original = await sample()
    original.addPage([250, 250])
    const copy = await editPdf(await sourceBytes(original))
    const info = copy.pdf!
    expect(info.canExtract).toBe(false)
    expect(() => editPage(freshReview(), info, 0, "exclude")).toThrow("protected")
    const moved = editPage(freshReview(), info, 1, { to: 0 })
    const result = await PDFDocument.load(await buffer(await copy.save(new Map([[0, "Piura"]]), moved.design)))
    expect(result.getPage(1).getWidth()).toBe(360)
    const city = result.getForm().getTextField("Ciudad")
    expect(city.getText()).toBe("Piura")
    expect(city.acroField.getWidgets()[0].P()?.toString()).toEqual(result.getPage(1).ref.toString())
    expect(result.getForm().getTextField("No editable").isReadOnly()).toBe(true)
  })

  it("detects malformed page sets and declines reordering a labeled page tree", async () => {
    const sample = await PDFDocument.create()
    sample.addPage()
    sample.addPage()
    sample.catalog.set(PDFName.of("PageLabels"), sample.context.obj({ Nums: [0, { S: "D" }] }))
    const source = await editPdf(await sourceBytes(sample))
    expect(source.pdf!.canReorder).toBe(false)
    expect(() => editPage(freshReview(), source.pdf!, 0, { to: 1 })).toThrow("protected")
    const first = { page: 0, turns: 0, omit: false }
    const second = { ...first, page: 1 }
    for (const invalid of [[first, first], [first], [first, { ...second, turns: 3.5 }],
      [first, { ...second, page: 2 }], [first, { ...second, turns: -1 }]]) {
      expect(() => validatePages(source.pdf!, invalid)).toThrow("invalidPdf")
    }
    const rotated = editPage(freshReview(), source.pdf!, 1, "right")
    expect(editPage(rotated, source.pdf!, 1, "left").design.pdfLayout).toBeUndefined()
    const restored = await PDFDocument.load(await buffer(await source.save(rotated.value, rotated.design)))
    expect(restored.getPage(1).getRotation().angle).toBe(90)
    expect(restored.catalog.has(PDFName.of("PageLabels"))).toBe(true)
  })
})

describe("closed PDF choices", () => {
  it("stores export codes separately from captions, maintains radio states, numeric multi-selection and the original", async () => {
    const bytes = await choiceBytes()
    const before = bytes.slice(0)
    const editor = await editPdf(bytes)
    expect(editor.blocks.map(row => [row.location, row.choice?.kind, row.text])).toEqual([
      ["Ciudad", "menu", "Lima"], ["Horario", "radio", "Mañana"], ["Zonas", "list", "Norte\nSur"], ["1", undefined, ""],
    ])
    expect(editor.blocks[0].choice?.labels).toEqual(cities)
    expect(editor.skipped).toBe(1)
    expect(replaceMatches(editor.blocks, new Map(), "Lima", "Cusco").size).toBe(0)
    const request = new Map([[0, "Cusco"], [1, "Tarde"], [2, "Sur\nSelva"]])
    const output = await buffer(await editor.save(request))
    expect(bytes).toEqual(before)
    const form = (await PDFDocument.load(output)).getForm()
    expect(form.getDropdown("Ciudad").getSelected()).toEqual(["PE-1"])
    expect(form.getDropdown("Ciudad").getOptions()).toEqual(cities)
    expect(form.getDropdown("Ciudad").isEditable()).toBe(false)
    expect(form.getDropdown("Ciudad").isRequired()).toBe(true)
    const radio = form.getRadioGroup("Horario")
    expect(radio.getSelected()).toBe("Tarde")
    expect(radio.acroField.getWidgets().map(widget => widget.getAppearanceState()?.decodeText())).toEqual(["Off", "1", "Off"])
    const list = form.getOptionList("Zonas")
    expect(list.getSelected()).toEqual(["Sur", "Selva"])
    expect(list.getOptions()).toEqual(regions)
    expect(list.isMultiselect()).toBe(true)
    expect(String(list.acroField.dict.lookup(PDFName.of("I")))).toBe("[ 2 10 ]")
    expect(form.getDropdown("Control interno").getSelected()).toEqual(["Solo lectura"])
    expect(form.getDropdown("Control interno").isReadOnly()).toBe(true)
    const reopened = await editPdf(output)
    expect(reopened.blocks.map(row => row.text)).toEqual(["Cusco", "Tarde", "Sur\nSelva", ""])
    const cleared = await editPdf(await buffer(await reopened.save(new Map([[2, ""]]))))
    expect(cleared.blocks[2].text).toBe("")
    const single = await editPdf(await buffer(await editor.save(new Map([[1, "Noche"]]))))
    expect(single.blocks.map(row => row.text)).toEqual(["Lima", "Noche", "Norte\nSur", ""])
  })

  it("refuses unknown options, invalid order, repeated and missing required values even through a raw change map", async () => {
    const editor = await editPdf(await choiceBytes())
    for (const [index, text] of [[0, "PE-1"], [0, "Otro"], [0, ""], [0, "Tacna\nCusco"],
      [1, ""], [1, "Off"], [2, "Norte\nNorte"], [2, "Valle\nSur"], [2, "Norte\n"]] as const) {
      expect(() => editReview(freshReview(), editor.blocks, new Map([[index, text]]))).toThrow("invalidValue")
      await expect(editor.save(new Map([[index, text]]))).rejects.toThrow("invalidValue")
    }
  })

  it("leaves duplicate, editable and inconsistent fields untouched even when other inputs change", async () => {
    const pdf = await choiceFixture()
    const form = pdf.getForm()
    form.getDropdown("Ciudad").enableEditing()
    form.getOptionList("Zonas").setOptions(["Lima", "Lima"])
    const duplicate = form.createDropdown("Ambigua")
    duplicate.acroField.setOptions(["Uno", "Dos"].map(name => ({
      display: PDFHexString.fromText(name), value: PDFHexString.fromText("valor"),
    })))
    const broken = form.createDropdown("Desconocida")
    broken.setOptions(["X", "Y"])
    broken.acroField.dict.set(PDFName.of("V"), PDFHexString.fromText("Z"))
    const editor = await editPdf(new Uint8Array(await pdf.save({ updateFieldAppearances: false })).buffer)
    expect(editor.blocks.map(row => row.location)).toEqual(["Horario", "1"])
    expect(editor.skipped).toBe(5)
    const result = await PDFDocument.load(await buffer(await editor.save(new Map([[0, "Tarde"]]))))
    expect(result.getForm().getDropdown("Ciudad").getSelected()).toEqual(["PE-0"])
    expect(result.getForm().getDropdown("Desconocida").getSelected()).toEqual(["Z"])
    expect(result.getForm().getOptionList("Zonas").getOptions()).toEqual(["Lima", "Lima"])
  })

  it("binds by stable field order through moves, undo and redo, including a single-select list", async () => {
    const source = await choiceFixture()
    source.addPage([390, 450])
    const list = source.getForm().getOptionList("Zonas")
    list.select("Este")
    list.disableMultiselect()
    const bytes = new Uint8Array(await source.save({ updateFieldAppearances: false })).buffer
    const copy = await editPdf(bytes)
    expect(copy.blocks[2].choice?.multiple).toBe(false)
    expect(() => editReview(freshReview(), copy.blocks, new Map([[2, "Este\nCosta"]]))).toThrow("invalidValue")
    const draft = editReview(freshReview(), copy.blocks, new Map([[2, "Sierra"]]))
    const undone = revision(draft, "undo")
    expect(undone.value.size).toBe(0)
    const reordered = editPage(revision(undone, "redo"), copy.pdf!, 1, { to: 0 })
    const blob = await copy.save(reordered.value, reordered.design)
    const output = await PDFDocument.load(await buffer(blob))
    const selected = output.getForm().getOptionList("Zonas")
    expect(selected.isMultiselect()).toBe(false)
    expect(selected.getSelected()).toEqual(["Sierra"])
    expect(selected.acroField.getWidgets()[0].P()).toBe(output.getPage(1).ref)
    expect((await editPdf(await buffer(blob))).blocks[2].text).toBe("Sierra")
  })

  it("rejects a cyclic form before descending into native form fields", async () => {
    const pdf = await choiceFixture()
    const field = pdf.getForm().getDropdown("Ciudad")
    field.acroField.dict.set(PDFName.of("Kids"), pdf.context.obj([field.ref]))
    await expect(editPdf(new Uint8Array(await pdf.save({ updateFieldAppearances: false })).buffer)).rejects.toThrow("invalidPdf")
  })
})

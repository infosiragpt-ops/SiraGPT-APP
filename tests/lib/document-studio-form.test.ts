import { describe, expect, it } from "vitest"
import { PDFDocument, PDFName, StandardFonts, TextAlignment, layoutMultilineText } from "pdf-lib"
import { appearanceLines } from "@/lib/documents/pdf-text"
import { checkFormDraft, editFormItem, moveFormItem, newFormItem, type FormKind, type PdfFormDraft } from "@/lib/documents/pdf-form-draft"
import { createPdf, editPdf } from "@/lib/documents/pdf"

function item(kind: FormKind, label: string, options = "", required = false) {
  return { ...newFormItem(kind, label), options, required }
}
function draft(): PdfFormDraft {
  return { title: "Inscripción", fields: [
    item("line", "Nombre", "", true),
    item("radio", "Turno", "Mañana\nTarde\nNoche"),
    item("menu", "Ciudad", "Lima\nCusco"),
    item("check", "Recibir noticias"),
    item("area", "Comentarios"),
    item("list", "Trayecto", "Ida\nVuelta\nExtra"),
    item("line", "Nombre"),
  ] }
}
function bytes(blob: Blob) {
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(blob)
  })
}

describe("native fillable PDFs", () => {
  it("builds six native field types, associates repeated captions by position and fills a second copy", async () => {
    const pending = draft()
    const file = createPdf("", pending)
    Object.assign(pending.fields[0], { label: "Mutated while awaiting font" })
    const source = await bytes(await file)
    const original = await PDFDocument.load(source)
    expect(original.getTitle()).toBe("Inscripción")
    expect(original.getForm().getFields().map(field => field.getName())).toEqual([
      "01 · Nombre", "02 · Turno", "03 · Ciudad", "04 · Recibir noticias", "05 · Comentarios", "06 · Trayecto", "07 · Nombre",
    ])
    expect(original.getForm().getTextField("01 · Nombre").isRequired()).toBe(true)
    expect(original.getForm().getTextField("05 · Comentarios").isMultiline()).toBe(true)
    expect(original.getForm().getCheckBox("04 · Recibir noticias").isChecked()).toBe(false)
    expect(original.getForm().getRadioGroup("02 · Turno").getSelected()).toBeUndefined()
    expect(original.getForm().getDropdown("03 · Ciudad").getSelected()).toEqual([])
    expect(original.getForm().getOptionList("06 · Trayecto").isMultiselect()).toBe(true)
    const editor = await editPdf(source)
    expect(editor.skipped).toBe(0)
    expect(editor.blocks[1].choice?.labels).toEqual(["Mañana", "Tarde", "Noche"])
    const output = await bytes(await editor.save(new Map([
      [1, "Noche"], [2, "Cusco"], [3, "TRUE"], [4, "Hola\nGracias"], [5, "Ida\nExtra"], [6, "Segundo"],
    ])))
    const copy = await editPdf(output)
    expect(copy.blocks.slice(0, 7).map(block => block.text)).toEqual([
      "", "Noche", "Cusco", "TRUE", "Hola\nGracias", "Ida\nExtra", "Segundo",
    ])
    expect((await editPdf(source)).blocks[6].text).toBe("")
  })

  it("keeps printed instructions on separate pages and every control of each field together inside bounds", async () => {
    const labels = Array.from({ length: 10 }, (_, i) => "W".repeat(45) + i).join("\n")
    const long = { title: "W".repeat(72), fields: Array.from({ length: 40 }, (_, i) =>
      item(i % 2 ? "list" : "radio", "W".repeat(88) + ".", labels, i % 3 === 0)) }
    const copy = await PDFDocument.load(await bytes(await createPdf("# Introducción\nLea el anexo.", long)))
    expect(copy.getPageCount()).toBeGreaterThan(10)
    expect(copy.getPage(0).node.Annots()?.size() ?? 0).toBe(0)
    const widgets = copy.getForm().getFields()
    expect(widgets).toHaveLength(40)
    for (const field of widgets) {
      const group = field.acroField.getWidgets()
      expect(new Set(group.map(widget => String(widget.P()))).size).toBe(1)
      for (const widget of group) {
        const { x, y, width, height } = widget.getRectangle()
        expect(x).toBeGreaterThan(45)
        expect(x + width).toBeLessThan(550)
        expect(y).toBeGreaterThan(60)
        expect(y + height).toBeLessThan(760)
        expect(widget.dict.has(PDFName.of("A")) || widget.dict.has(PDFName.of("AA"))).toBe(false)
      }
    }
  }, 20_000)

  it("refuses incomplete, duplicated, ambiguous and unsupported choices instead of silently dropping them", async () => {
    expect(checkFormDraft(draft())).toBeUndefined()
    for (const [patch, issue] of [
      [{ options: "Lima\nLIMA" }, "duplicates"],
      [{ options: "Valle" }, "choices"],
      [{ options: "1\n\n2" }, "choices"],
      [{ options: "Sí\nNo\n🚩" }, "encoding"],
      [{ options: Array.from({ length: 11 }, (_, i) => String(i)).join("\n") }, "choices"],
      [{ label: " " }, "label"],
    ] as const) {
      const changed = editFormItem(draft(), 2, patch)
      expect(checkFormDraft(changed)).toEqual({ index: 2, error: issue })
      await expect(createPdf("", changed)).rejects.toThrow()
    }
    for (const fields of [[], Array(41).fill(item("area", "Nombre"))]) {
      await expect(createPdf("", { title: "Ficha", fields })).rejects.toThrow()
    }
    await expect(createPdf("", { title: "", fields: draft().fields })).rejects.toThrow()
  })

  it("matches the PDF renderer's line breaks and rejects any line outside the widget", async () => {
    const doc = await PDFDocument.create()
    const font = await doc.embedFont(StandardFonts.Helvetica)
    for (const value of [
      "  Encabezado\t   Ventas  ", "Gobierno local\n\n Aportes\n", "Niñez y acción. ¿Qué día?",
      "SinEspaciosLargos", "a ".repeat(38), "a   b \nc  ", "W á—tención", "    ", "Primera parte. ".repeat(4),
    ]) {
      for (const width of [13, 62, font.widthOfTextAtSize("Primera", 11), 228]) {
        const height = 106
        const { lineHeight, lines } = layoutMultilineText(value, {
          alignment: TextAlignment.Left, font, fontSize: 11, bounds: { x: 0, y: 0, width, height },
        })
        const fits = lines.length * lineHeight + .30 * 11 <= height && lines.every(line => line.width <= width)
        expect(appearanceLines(value, font, 11, width, height)).toEqual(fits ? lines.map(l => l.text).join("\n") : undefined)
      }
    }
  })

  it("wraps a long answer for each widget without inserting soft line breaks into the original value", async () => {
    const doc = await PDFDocument.create()
    const page = doc.addPage([595, 842])
    const notes = doc.getForm().createTextField("Notas")
    notes.enableMultiline()
    notes.addToPage(page, { x: 30, y: 420, width: 510, height: 360 })
    notes.addToPage(page, { x: 30, y: 30, width: 237, height: 360 })
    notes.setFontSize(11)
    const input = await doc.save()
    const original = await editPdf(new Uint8Array(input).buffer)
    const text = "  M ".repeat(320) + "\nSegunda línea  "
    const blob = await original.save(new Map([[0, text]]))
    const data = await bytes(blob)
    expect((await editPdf(data)).blocks[0].text).toBe(text)
    const reopened = (await PDFDocument.load(data)).getForm().getTextField("Notas")
    expect(reopened.getText()).toBe(text)
    expect(reopened.acroField.getWidgets()).toHaveLength(2)
    expect(original.blocks[0].text).toBe("")
  })

  it("rejects clipped text including unbroken words and tall answers before saving a copy", async () => {
    const doc = await editPdf(await bytes(await createPdf("", draft())))
    await expect(doc.save(new Map([[0, "W".repeat(120)]]))).rejects.toThrow("pdfFieldFit")
    await expect(doc.save(new Map([[4, "Línea\n".repeat(15)]]))).rejects.toThrow("pdfFieldFit")
    await expect(doc.save(new Map([[4, "L".repeat(110)]]))).rejects.toThrow("pdfFieldFit")
    const shorter = await bytes(await doc.save(new Map([[4, "Una línea\nOtra línea"]])))
    expect((await editPdf(shorter)).blocks[4].text).toBe("Una línea\nOtra línea")
  })

  it("moves questions as whole records and protects the last remaining field", () => {
    const original = draft()
    const swapped = moveFormItem(original, 1, 3)
    expect(swapped.fields[3]).toBe(original.fields[1])
    expect(original.fields[1].options).toContain("Mañana")
    expect(moveFormItem(swapped, 3, null).fields).toHaveLength(6)
    expect(() => moveFormItem(swapped, 0, 12)).toThrow()
    expect(() => moveFormItem({ title: "Ficha", fields: [original.fields[0]] }, 0, null)).toThrow()
  })
})

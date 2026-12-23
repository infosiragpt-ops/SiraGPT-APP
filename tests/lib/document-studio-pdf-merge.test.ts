// @vitest-environment node
import { describe, expect, it, vi } from "vitest"
import { PDFDocument, PDFName, PDFNumber, PDFRef, degrees } from "pdf-lib"
import { editPdf } from "@/lib/documents/pdf"
import { findPdfText } from "@/lib/documents/pdf-find"
import { readPdfIndex } from "@/lib/documents/pdf-find-reader"
import { mergePdfFiles, mergePdfs, PDF_MERGE_LIMITS } from "@/lib/documents/pdf-merge"

const key = PDFName.of
const bytes = async (doc: PDFDocument) =>
  new Uint8Array(await doc.save({ updateFieldAppearances: false })).buffer

async function sample(...labels: string[]) {
  const doc = await PDFDocument.create()
  doc.setTitle("Título de origen")
  for (const label of labels) {
    const page = doc.addPage([400, 620])
    page.drawText(label, { x: 60, y: 400, size: 18 })
  }
  return doc
}

describe("joining local PDFs in a new, editable copy", () => {
  it("preserves searchable text, inherited resources and crop boxes in the chosen file and page order", async () => {
    const first = await sample("Lima Norte", "Lima Sur")
    const next = await sample("Lima Centro")
    const page = next.getPage(0)
    page.setRotation(degrees(270))
    page.setCropBox(20, 30, 350, 500)
    for (const name of ["MediaBox", "CropBox", "Rotate", "Resources"]) {
      next.catalog.Pages().set(key(name), page.node.get(key(name))!)
      page.node.delete(key(name))
    }
    const source = await bytes(first)
    const before = source.slice(0)
    const edit = await editPdf(source)
    const edited = await edit.save(new Map(), { pdfLayout: [
      { page: 1, turns: 1, omit: false }, { page: 0, turns: 2, omit: false },
    ] })
    const file = new File([await bytes(next)], "muestra.pdf")
    const files = [file, edited]
    const saving = mergePdfFiles(files)
    files.reverse()
    const blob = await saving
    expect(blob.type).toBe("application/pdf")
    const result = await blob.arrayBuffer()
    const copied = await PDFDocument.load(result)
    expect(copied.getTitle()).toBeUndefined()
    expect(copied.getPage(0).getCropBox()).toEqual({ x: 20, y: 30, width: 350, height: 500 })
    expect(copied.getPages().map(p => p.getRotation().angle)).toEqual([270, 90, 180])
    const reopened = await editPdf(result)
    const pdf = reopened.pdf!
    expect(pdf).toMatchObject({ count: 3, canReorder: true, canExtract: true })
    const engine = await import("pdfjs-dist/legacy/build/pdf.mjs")
    const task = engine.getDocument({ data: new Uint8Array(pdf.previewBytes()), isEvalSupported: false, verbosity: 0 })
    try {
      const index = await readPdfIndex(await task.promise, pdf, [0, 1, 2], new AbortController().signal, vi.fn())
      expect(index).toMatchObject({ partial: false, empty: 0 })
      const pages = (query: string) => findPdfText(index.pages, query).hits.map(hit => hit.page)
      expect(pages("Lima")).toEqual([0, 1, 2])
      expect(pages("Centro")).toEqual([0])
      expect(pages("Sur")).toEqual([1])
      expect(pages("Norte")).toEqual([2])
    } finally { await task.destroy() }
    expect(source).toEqual(before)
    expect(edit.pdf!.previewBytes()).toEqual(before)
    expect((await PDFDocument.load(await file.arrayBuffer())).getTitle()).toBe("Título de origen")
  }, 15_000)

  it("snapshots mutable buffers before parsing and keeps repeated sources independent", async () => {
    const input = await bytes(await sample("Anexo"))
    const saving = mergePdfs([input, input])
    new Uint8Array(input).fill(0)
    const copy = await editPdf(await (await saving).arrayBuffer())
    const revised = await copy.save(new Map(), { pdfLayout: [
      { page: 0, turns: 1, omit: false }, { page: 1, turns: 0, omit: false },
    ] })
    const doc = await PDFDocument.load(await revised.arrayBuffer())
    expect(doc.getPages().map(p => p.getRotation().angle)).toEqual([90, 0])
    expect(doc.getPage(0).ref).not.toBe(doc.getPage(1).ref)
  })

  it("checks input count and aggregate bytes before reading files, then limits total pages", async () => {
    const source = await bytes(await sample("Control"))
    const file = new File([source], "control.pdf")
    const read = vi.spyOn(file, "arrayBuffer")
    await expect(mergePdfs([source])).rejects.toThrow("limit")
    await expect(mergePdfFiles(Array(PDF_MERGE_LIMITS.files + 1).fill(file))).rejects.toThrow("limit")
    await expect(mergePdfFiles([file, new Blob([new Uint8Array(PDF_MERGE_LIMITS.bytes)])])).rejects.toThrow("limit")
    expect(read).not.toHaveBeenCalled()
    const pages = await PDFDocument.create()
    for (let i = 0; i < PDF_MERGE_LIMITS.pages / 2; i++) pages.addPage()
    const half = await bytes(pages)
    await expect(mergePdfs([half, half, source])).rejects.toThrow("limit")
    const full = await mergePdfs([half, half])
    expect((await PDFDocument.load(await full.arrayBuffer())).getPageCount()).toBe(PDF_MERGE_LIMITS.pages)
  })

  it("refuses invalid file contents, a failed read and an incomplete read without returning a partial PDF", async () => {
    const source = await bytes(await sample("Control"))
    const file = new File([source], "muestra.pdf")
    await expect(mergePdfFiles([file, new File(["Texto"], "falso.pdf", { type: "application/pdf" })])).rejects.toThrow("invalidPdf")
    const read = vi.spyOn(file, "arrayBuffer")
    read.mockRejectedValueOnce(new Error("read error"))
    await expect(mergePdfFiles([file, file])).rejects.toThrow("invalidPdf")
    read.mockResolvedValueOnce(source.slice(0, -1))
    await expect(mergePdfFiles([file, file])).rejects.toThrow("invalidPdf")
    expect(await file.arrayBuffer()).toEqual(source)
  })

  it("blocks links across pages, form widgets and unsupported document features in either input", async () => {
    const source = await bytes(await sample("Control"))
    const changed = await sample("Origen", "Destino")
    const { context } = changed
    changed.getPage(0).node.addAnnot(context.register(context.obj({
      Type: "Annot", Subtype: "Link", Rect: [5, 5, 80, 30], Dest: [changed.getPage(1).ref, "Fit"],
    })))
    const linked = await bytes(changed)
    const original = linked.slice(0)
    await expect(mergePdfs([source, linked])).rejects.toThrow("protected")
    expect(linked).toEqual(original)
    const form = await sample("Formulario")
    form.getForm().createTextField("Ciudad").addToPage(form.getPage(0))
    await expect(mergePdfs([await bytes(form), source])).rejects.toThrow("protected")
    for (const feature of ["PageLabels", "StructTreeRoot", "Outlines", "Names", "OCProperties", "OutputIntents", "Collection"]) {
      const doc = await sample("Estructura")
      doc.catalog.set(key(feature), doc.context.obj({}))
      await expect(mergePdfs([source, await bytes(doc)]), feature).rejects.toThrow("protected")
    }
  })

  it("applies the editor's active-content and signature checks and refuses an encryption dictionary", async () => {
    const plain = await bytes(await sample("Control"))
    const signed = await sample("Firma")
    signed.context.register(signed.context.obj({ Type: "Sig", ByteRange: [0, 5, 8, 10] }))
    await expect(mergePdfs([plain, await bytes(signed)])).rejects.toThrow("unsafe")
    const active = await sample("Acción")
    active.catalog.set(key("OpenAction"), active.context.obj([active.getPage(0).ref, "Fit"]))
    await expect(mergePdfs([await bytes(active), plain])).rejects.toThrow("unsafe")
    const marked = await sample("Cifrado")
    marked.context.trailerInfo.Encrypt = marked.context.register(marked.context.obj({ Filter: "Standard" }))
    await expect(mergePdfs([plain, await bytes(marked)])).rejects.toThrow("invalidPdf")
  })

  it("rejects inconsistent page counts, broken references and ambiguous orientations", async () => {
    const plain = await bytes(await sample("Control"))
    const inconsistent = await sample("Árbol")
    inconsistent.catalog.Pages().set(key("Count"), PDFNumber.of(4))
    await expect(mergePdfs([plain, await bytes(inconsistent)])).rejects.toThrow("invalidPdf")
    const broken = await sample("Recurso")
    broken.getPage(0).node.set(key("Contents"), PDFRef.of(800))
    await expect(mergePdfs([plain, await bytes(broken)])).rejects.toThrow("invalidPdf")
    const rotated = await sample("Giro")
    rotated.getPage(0).node.set(key("Rotate"), PDFNumber.of(40))
    await expect(mergePdfs([plain, await bytes(rotated)])).rejects.toThrow("invalidPdf")
  })

  async function image(rgb: number[]) {
    const doc = await PDFDocument.create()
    const page = doc.addPage()
    const ctx = doc.context
    const pixel = ctx.register(ctx.stream(Uint8Array.from(rgb), {
      Type: "XObject", Subtype: "Image", Width: 1, Height: 1, ColorSpace: "DeviceRGB", BitsPerComponent: 8,
    }))
    page.node.Resources()!.set(key("XObject"), ctx.obj({ Im: pixel }))
    page.node.set(key("Contents"), ctx.register(ctx.stream("q 100 0 0 100 10 10 cm /Im Do Q\n")))
    return bytes(doc)
  }

  it.each(["text", "image"])("detects substituted %s with the same page count, dimensions and object numbers", async kind => {
    const a = kind === "image" ? await image([255, 0, 0]) : await bytes(await sample("Origen A"))
    const b = kind === "image" ? await image([0, 0, 255]) : await bytes(await sample("Origen B"))
    const swapped = await (await mergePdfs([b, a])).arrayBuffer()
    const save = vi.spyOn(PDFDocument.prototype, "save").mockResolvedValueOnce(new Uint8Array(swapped))
    try { await expect(mergePdfs([a, b])).rejects.toThrow("verify") }
    finally { save.mockRestore() }
  })
})

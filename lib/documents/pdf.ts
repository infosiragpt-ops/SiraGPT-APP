import {
  PDFArray, PDFCheckBox, PDFDict, PDFDocument, PDFName, PDFStream, PDFTextField,
  PDFNumber, PDFPageLeaf, PDFRef, StandardFonts, degrees, rgb, type PDFObject, type PDFPage, type PDFFont,
} from "pdf-lib"
import { checkChanges, checkText, DocumentProblem, mime, requireValue, type EditableCopy, type PdfEntry, type PdfSource, type TextBlock } from "./model"
import { encodable, updateTextAppearance, wrap } from "./pdf-text"
import { checkFormDraft, type PdfFormDraft } from "./pdf-form-draft"
import { inspectChoice, isNativeChoice, setChoice, type NativeChoice } from "./pdf-choices"
import { layoutChanged, orderedPages, validatePages } from "./pdf-layout"
import { validateHighlights } from "./pdf-marks"
import { appendHighlights, verifyHighlights, visibleBox } from "./pdf-annotations"

import { PDF_LIMITS } from "./pdf-limits"
const MAX_PAGES = PDF_LIMITS.pages
const MAX_TEXT = 160_000
const blue = rgb(0.075, 0.345, 0.98)
const dark = rgb(0.06, 0.13, 0.26)
const gray = rgb(0.28, 0.34, 0.43)

async function appendText(doc: PDFDocument, text: string) {
  checkText(text, MAX_TEXT)
  const body = await doc.embedFont(StandardFonts.Helvetica)
  const bold = await doc.embedFont(StandardFonts.HelveticaBold)
  let page: PDFPage | undefined
  let y = 0
  const addPage = () => {
    requireValue(doc.getPageCount() < MAX_PAGES, "limit")
    const sheet = doc.addPage([595.28, 841.89])
    sheet.drawRectangle({ x: 53, y: 784, width: 34, height: 3, color: blue })
    sheet.drawLine({ start: { x: 53, y: 50 }, end: { x: 542, y: 50 }, color: rgb(.86, .89, .93), thickness: 0.6 })
    sheet.drawText(String(doc.getPageCount()), { x: 520, y: 30, color: gray, font: body, size: 9 })
    y = 747
    return sheet
  }
  for (const raw of text.replace(/\r\n?/g, "\n").split("\n")) {
    const heading = /^(#{1,3})\s+(.+)$/.exec(raw)
    if (!raw.trim()) { y -= 10; continue }
    const font = heading ? bold : body
    const size = heading ? [0, 23, 17, 14][heading[1].length] : 11.5
    const step = size * 1.45
    if (heading && y < 85 + step * 2) page = addPage()
    for (const value of wrap(heading?.[2] || raw, font, size, 488)) {
      if (!page || y < 68) page = addPage()
      page.drawText(value, { x: 53, y, font, size, color: heading ? dark : gray })
      y -= step
    }
    y -= heading ? 6 : 3
  }
}

async function pdfBlob(doc: PDFDocument, receipts: ReturnType<typeof appendHighlights> = [],
  expectedFields?: ReturnType<typeof inspectFields>["blocks"]) {
  const output = await doc.save({ updateFieldAppearances: false, addDefaultPage: false })
  const check = await PDFDocument.load(output, { updateMetadata: false })
  requireValue(check.getPageCount() === doc.getPageCount() && check.getPageCount() > 0, "verify")
  const expected = doc.getPages()
  check.getPages().forEach((page, index) => {
    const source = expected[index]
    requireValue(page.ref.toString() === source.ref.toString() &&
      page.getWidth() === source.getWidth() && page.getHeight() === source.getHeight() &&
      page.getRotation().angle === source.getRotation().angle, "verify")
  })
  if (expectedFields) {
    const { blocks } = inspectFields(check)
    requireValue(blocks.length === expectedFields.length && blocks.every((field, index) => {
      const expected = expectedFields[index]
      return field.kind === expected.kind && field.location === expected.location && field.text === expected.text &&
        JSON.stringify(field.choice) === JSON.stringify(expected.choice)
    }), "verify")
  }
  verifyHighlights(check, receipts)
  return new Blob([new Uint8Array(output)], { type: mime("pdf") })
}

export async function createPdf(text: string, draft?: PdfFormDraft, spanish = true) {
  const form = draft && { title: draft.title, fields: draft.fields.map(field => ({ ...field })) }
  requireValue(text.trim() || form, "noContent")
  if (form) {
    const issue = checkFormDraft(form)
    requireValue(!issue, issue?.error === "encoding" ? "encoding" : "invalidValue")
  }
  const doc = await PDFDocument.create()
  doc.setCreator("SiraGPT")
  if (text.trim()) await appendText(doc, text)
  if (!form) return pdfBlob(doc)
  const { addFormPages } = await import("./pdf-form-writer")
  await addFormPages(doc, form, spanish, MAX_PAGES)
  const { blocks, skipped } = inspectFields(doc)
  requireValue(!skipped && blocks.length === form.fields.length, "verify")
  return pdfBlob(doc, [], blocks)
}

// Keep the source PDF inert. Reject active actions and signed forms instead
// of invalidating signatures or importing executable content into a new file.
function checkObjects(doc: PDFDocument, standalone: boolean) {
  const seen = new Set<PDFObject>()
  const visit = (obj: PDFObject, depth: number) => {
    if (seen.has(obj)) return
    // The page copier allocates a fresh reference even when a source target
    // does not exist. Reject these before attempting a cross-document copy.
    if (standalone && obj instanceof PDFRef) requireValue(doc.context.lookup(obj), "invalidPdf")
    if (obj instanceof PDFName) {
      requireValue(!/^(Sig|DocMDP|JavaScript|Launch|Rendition|GoToR|SubmitForm|ImportData|RichMedia|Sound|Movie|EmbeddedFile)$/.test(obj.decodeText()), "unsafe")
    }
    requireValue(seen.size < 100_000 && depth < 50, "limit")
    seen.add(obj)
    if (obj instanceof PDFStream) visit(obj.dict, depth + 1)
    else if (obj instanceof PDFArray) {
      for (const value of obj.asArray()) visit(value, depth + 1)
    } else if (obj instanceof PDFDict) {
      for (const [key, value] of obj.entries()) {
        requireValue(!/^(JS|JavaScript|AA|OpenAction|Launch|EmbeddedFiles|RichMediaContent|XFA|EF|ByteRange|Perms)$/.test(key.decodeText()), "unsafe")
        visit(value, depth + 1)
      }
    }
  }
  for (const [, value] of doc.context.enumerateIndirectObjects()) visit(value, 0)
}

// Check the page tree before PDF-lib recursively enumerates or ascends it.
// Repeated children and broken parent links cannot have a stable page id.
function checkPageTree(doc: PDFDocument, standalone: boolean) {
  const visited = new Set<PDFObject>()
  let leaves = 0
  const walk = (node: PDFDict, parent: PDFDict | undefined, depth: number) => {
    requireValue(depth <= 32 && visited.size < 1200 && !visited.has(node), "invalidPdf")
    visited.add(node)
    requireValue(node.lookup(PDFName.of("Parent")) === parent, "invalidPdf")
    if (node instanceof PDFPageLeaf) {
      requireValue(++leaves <= MAX_PAGES, "limit")
      return
    }
    const start = leaves
    const children = node.lookup(PDFName.of("Kids"))
    requireValue(children instanceof PDFArray && children.size() <= 1200, "invalidPdf")
    for (const ref of children.asArray()) {
      requireValue(ref instanceof PDFRef, "invalidPdf")
      const child = doc.context.lookup(ref)
      requireValue(child instanceof PDFDict, "invalidPdf")
      walk(child, node, depth + 1)
    }
    if (standalone) {
      const count = node.lookup(PDFName.of("Count"))
      requireValue(count instanceof PDFNumber && count.asNumber() === leaves - start, "invalidPdf")
    }
  }
  walk(doc.catalog.Pages(), undefined, 0)
  requireValue(leaves > 0, "invalidPdf")
}

function pdfSource(doc: PDFDocument, bytes: ArrayBuffer): PdfSource {
  const has = (name: string) => doc.catalog.has(PDFName.of(name))
  const canReorder = !["PageLabels", "StructTreeRoot", "Threads"].some(has)
  const canExtract = canReorder && !["Outlines", "AcroForm", "Dests", "Names", "OCProperties"].some(has)
    && doc.getPages().every(page => !page.node.Annots()?.size() && !page.node.has(PDFName.of("B")))
  const frames = Object.freeze(doc.getPages().map(visibleBox))
  return Object.freeze({ count: doc.getPageCount(), canReorder, canExtract, frames, previewBytes: () => bytes.slice(0) })
}

async function arrange(doc: PDFDocument, layout: readonly PdfEntry[]) {
  const leaves = doc.getPages().slice()
  for (const { page, turns } of layout) {
    if (!turns) continue
    const current = leaves[page].getRotation().angle
    requireValue(Number.isFinite(current) && current % 90 === 0, "invalidPdf")
    leaves[page].setRotation(degrees(((current + turns * 90) % 360 + 360) % 360))
  }
  if (layout.some(entry => entry.omit)) {
    // Build a new page tree from the selected leaves. Removing a page
    // alone would leave all of its orphaned objects in the output PDF.
    const selected = await PDFDocument.create()
    const pages = await selected.copyPages(doc, layout.filter(e => !e.omit).map(e => e.page))
    for (const page of pages) selected.addPage(page)
    return selected
  }
  if (layout.some((entry, i) => entry.page !== i)) {
    // Preserve the page refs (including widget links) and make inherited
    // dimensions, fonts, crop boxes and rotation independent of the old parent.
    for (const page of leaves) {
      for (const key of PDFPageLeaf.InheritableEntries) {
        const name = PDFName.of(key)
        const value = page.node.getInheritableAttribute(name)
        if (value && !page.node.has(name)) page.node.set(name, value)
      }
    }
    for (let i = leaves.length - 1; i >= 0; i--) doc.removePage(i)
    for (const entry of layout) doc.addPage(leaves[entry.page])
    requireValue(doc.getPages().every((page, index) => page.ref === leaves[layout[index].page].ref), "verify")
  }
  return doc
}

async function loadPdf(bytes: ArrayBuffer, standalone: boolean) {
  requireValue(bytes.byteLength <= PDF_LIMITS.bytes, "limit")
  requireValue(new TextDecoder().decode(bytes.slice(0, 5)) === "%PDF-", standalone ? "invalidPdf" : "invalid")
  let doc: PDFDocument
  try { doc = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true }) }
  catch { throw new DocumentProblem("invalidPdf") }
  checkObjects(doc, standalone)
  checkPageTree(doc, standalone)
  const pages = doc.getPageCount()
  requireValue(pages && pages <= MAX_PAGES, "limit")
  return doc
}

/** Only pages that the editor can extract without form, link or tree dependencies. */
export async function loadStandalonePdf(bytes: ArrayBuffer) {
  const doc = await loadPdf(bytes, true)
  const source = pdfSource(doc, bytes)
  requireValue(source.canExtract, "protected")
  requireValue(source.frames?.every(Boolean), "invalidPdf")
  return doc
}

async function inspectPdf(bytes: ArrayBuffer) {
  const doc = await loadPdf(bytes, false)
  const pages = doc.getPageCount()
  const { blocks, editable, skipped } = inspectFields(doc)
  for (let p = 1; p <= pages; p++) blocks.push({ kind: "note", location: String(p), page: p - 1, text: "" })
  return { doc, blocks, editable, skipped }
}

// Reject malformed cycles before pdf-lib follows inherited properties or
// enumerates descendants. A valid field or widget has only one parent.
function validateFieldTree(doc: PDFDocument) {
  const form = doc.catalog.lookup(PDFName.of("AcroForm"))
  requireValue(form instanceof PDFDict, "invalidPdf")
  const visited = new Set<PDFDict>()
  function walk(array: PDFObject | undefined, parent: PDFDict | undefined, depth: number) {
    if (!array) return
    requireValue(array instanceof PDFArray, "invalidPdf")
    requireValue(depth <= 32 && array.size() <= 5000, "limit")
    for (let i = 0; i < array.size(); i++) {
      const item: PDFObject | undefined = array.lookup(i)
      requireValue(item instanceof PDFDict && !visited.has(item), "invalidPdf")
      const declared: PDFObject | undefined = item.lookup(PDFName.of("Parent"))
      requireValue(!declared || declared === parent, "invalidPdf")
      visited.add(item)
      requireValue(visited.size <= 5000, "limit")
      walk(item.lookup(PDFName.of("Kids")), item, depth + 1)
    }
  }
  walk(form.lookup(PDFName.of("Fields")), undefined, 0)
}

function inspectFields(doc: PDFDocument) {
  const present = doc.catalog.has(PDFName.of("AcroForm"))
  if (present) validateFieldTree(doc)
  const fields = present ? doc.getForm().getFields() : []
  requireValue(fields.length <= 1000, "limit")
  const editable: Array<PDFTextField | PDFCheckBox | NativeChoice> = []
  const blocks: TextBlock[] = []
  let total = 0
  for (const field of fields) {
    if (field.isReadOnly() || (field instanceof PDFTextField && field.isPassword())) continue
    const location = field.getName()
    if (isNativeChoice(field)) {
      const options = inspectChoice(field)
      if (!options) continue
      total += options.choice.labels.join("\n").length
      blocks.push({ kind: "field", location, ...options })
    } else if (field instanceof PDFTextField || field instanceof PDFCheckBox) {
      const text = field instanceof PDFTextField ? field.getText() || "" : field.isChecked() ? "TRUE" : "FALSE"
      blocks.push({ kind: field instanceof PDFTextField ? "field" : "boolean", location, text })
    } else continue
    requireValue((total += blocks[blocks.length - 1].text.length + location.length) <= MAX_TEXT, "limit")
    editable.push(field)
  }
  return { blocks, editable, skipped: fields.length - editable.length }
}

export async function editPdf(input: ArrayBuffer): Promise<EditableCopy> {
  const bytes = input.slice(0)
  const { blocks, skipped, doc: source } = await inspectPdf(bytes)
  const pdf = pdfSource(source, bytes)
  return {
    format: "pdf", blocks, skipped, pdf,
    async save(overlay, design) {
      const changes = new Map(overlay)
      const layout = orderedPages(pdf, design?.pdfLayout)
      validatePages(pdf, layout)
      const marks = design?.pdfHighlights ?? []
      validateHighlights(pdf, layout, marks)
      // Never use a later UI state when writing this immutable copy.
      const highlights = marks.map(mark => ({ ...mark }))
      if (changes.size || !layoutChanged(layout) && !highlights.length) checkChanges(blocks, changes)
      const { doc, editable, blocks: original } = await inspectPdf(bytes)
      const expectedFields = original.slice(0, editable.length)
      let font: Promise<PDFFont> | undefined
      const embed = () => font ??= doc.embedFont(StandardFonts.Helvetica)
      const notes = new Map<number, string>()
      for (const [i, value] of [...changes].sort(([a], [b]) => a - b)) {
        if (value === original[i].text) continue
        const field = editable[i]
        if (field) expectedFields[i] = { ...original[i], text: value }
        if (isNativeChoice(field)) {
          await setChoice(field, value, embed)
        } else if (field instanceof PDFTextField) {
          const font = await embed()
          encodable(font, value)
          requireValue((field.isMultiline() || !/[\r\n]/.test(value)) && value.length <= (field.getMaxLength() ?? 4096), "invalidValue")
          field.setText(value)
          updateTextAppearance(field, value, font)
        } else if (field instanceof PDFCheckBox) {
          requireValue(/^(true|false)$/i.test(value), "invalidValue")
          expectedFields[i].text = value.toUpperCase()
          if (value.toLowerCase() === "true") field.check()
          else field.uncheck()
          field.updateAppearances()
        } else {
          requireValue(value.trim(), "noContent")
          const position = layout.find(entry => entry.page === blocks[i].page)?.position
          requireValue(position, "protected")
          notes.set(position, "# p. " + position + "\n" + value)
        }
      }
      // Printed notes are an appendix. Never cover or rasterize original
      // content and never claim this is arbitrary in-place PDF reflow.
      const arranged = await arrange(doc, layout)
      if (notes.size) await appendText(arranged, [...notes.entries()].sort(([a], [b]) => a - b).map(([, note]) => note).join("\n\n"))
      return pdfBlob(arranged, appendHighlights(arranged, layout, highlights), expectedFields)
    },
  }
}

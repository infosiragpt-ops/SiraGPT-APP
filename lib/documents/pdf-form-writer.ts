import { PDFName, PDFString, PDFHexString, StandardFonts, rgb,
  type PDFDocument, type PDFField, type PDFPage } from "pdf-lib"
import { requireValue } from "./model"
import { formOptions, type PdfFormDraft } from "./pdf-form-draft"
import { wrap } from "./pdf-text"

const ink = rgb(.08, .13, .21)
const quiet = rgb(.3, .37, .46)
const blue = rgb(.08, .32, .83)
const edge = rgb(.57, .63, .7)
const canvas = rgb(.975, .984, .999)
const rule = rgb(.8, .84, .9)
const margin = 54
const width = 487
const common = { borderWidth: .75, borderColor: edge, textColor: ink, backgroundColor: canvas }

/** Native AcroForm controls plus permanent printed labels. Never interpret
 * any draft content as an action, script, submission target or link. */
export async function addFormPages(doc: PDFDocument, draft: PdfFormDraft, spanish: boolean, limit: number) {
  const regular = await doc.embedFont(StandardFonts.Helvetica)
  const bold = await doc.embedFont(StandardFonts.HelveticaBold)
  const form = doc.getForm()
  const title = draft.title.trim()
  doc.setTitle(title)
  doc.setLanguage(spanish ? "es" : "en")
  // Readers regenerating text after a manual edit need a form resource
  // dictionary in addition to the initial appearances on each widget.
  form.acroForm.dict.set(PDFName.of("DR"), doc.context.obj({ Font: { Helv: regular.ref, Helvetica: regular.ref } }))
  form.acroForm.dict.set(PDFName.of("DA"), PDFString.of("/Helvetica 11 Tf 0 g"))
  const required = draft.fields.some(field => field.required)
  const heading = wrap(title, bold, 21, width)
  let y = 0
  const newPage = () => {
    requireValue(doc.getPageCount() < limit, "limit")
    const page = doc.addPage([595.28, 841.89])
    page.drawRectangle({ x: margin, y: 789, width: 34, height: 3, color: blue })
    y = 753
    for (const line of heading) {
      page.drawText(line, { x: margin, y, size: 21, font: bold, color: ink })
      y -= 26
    }
    if (required) {
      page.drawText(spanish ? "* Campo obligatorio" : "* Required field",
        { x: margin, y: y + 3, size: 10, font: regular, color: quiet })
      y -= 14
    }
    page.drawLine({ start: { x: margin, y }, end: { x: margin + width, y }, thickness: .6, color: rule })
    page.drawLine({ start: { x: margin, y: 54 }, end: { x: margin + width, y: 54 }, thickness: .6, color: rule })
    page.drawText(String(doc.getPageCount()), { x: 520, y: 33, size: 10, font: regular, color: quiet })
    y -= 28
    return page
  }

  let page: PDFPage | undefined
  for (const [index, item] of draft.fields.entries()) {
    const caption = item.label.trim()
    // Field names are unique even for repeated questions. Periods in PDF
    // names indicate a hierarchy. Preserve punctuation in the label and /TU.
    const ordinal = String(index + 1).padStart(2, "0")
    const name = ordinal + " · " + caption.replaceAll(".", "·")
    const labels = wrap(caption + (item.required ? " *" : ""), bold, 12, width - (item.kind === "check" ? 60 : 32))
    const options = formOptions(item)
    const height = item.kind === "check" ? 0 : item.kind === "area" ? 92 :
      item.kind === "radio" ? 25 * options.length : item.kind === "list" ? 16 * options.length + 12 : 33
    const need = labels.length * 16 + height + 5
    if (!page || y - need < 65) page = newPage()
    const left = margin + 31
    page.drawText(ordinal, { x: margin, y, font: bold, size: 11, color: blue })
    const top = y
    for (const line of labels) {
      page.drawText(line, { x: item.kind === "check" ? left + 27 : left, y, font: bold, size: 12, color: ink })
      y -= 16
    }
    const rectangle = { ...common, font: regular, x: left, y: y - height, width: width - 31, height }
    let field: PDFField
    if (item.kind === "check") {
      const check = form.createCheckBox(name)
      check.addToPage(page, { ...common, x: left, y: top - 4, width: 16, height: 16 })
      field = check
    } else if (item.kind === "radio") {
      const group = form.createRadioGroup(name)
      for (const [n, label] of options.entries()) {
        const pos = y - n * 25 - 16
        group.addOptionToPage(label, page, { ...common, x: left, y: pos - 3, width: 15, height: 15 })
        page.drawText(label, { x: left + 26, y: pos, font: regular, size: 9.5, color: ink })
      }
      field = group
    } else if (item.kind === "menu" || item.kind === "list") {
      const choice = item.kind === "menu" ? form.createDropdown(name) : form.createOptionList(name)
      choice.setOptions(options)
      if (item.kind === "list") choice.enableMultiselect()
      choice.addToPage(page, rectangle)
      choice.setFontSize(10)
      field = choice
    } else {
      const text = form.createTextField(name)
      if (item.kind === "area") text.enableMultiline()
      text.setMaxLength(item.kind === "area" ? 800 : 120)
      text.addToPage(page, rectangle)
      text.setFontSize(11)
      field = text
    }
    field.acroField.dict.set(PDFName.of("TU"), PDFHexString.fromText(caption))
    if (item.required) field.enableRequired()
    y -= height + 26
  }
  form.updateFieldAppearances(regular)
}

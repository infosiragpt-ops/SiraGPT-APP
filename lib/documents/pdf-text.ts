import {
  adjustDimsForRotation, cleanText, defaultTextFieldAppearanceProvider, lineSplit, PDFHexString, reduceRotation,
  type PDFFont, type PDFTextField, type PDFWidgetAnnotation,
} from "pdf-lib"
import { DocumentProblem, requireValue } from "./model"

export function encodable(font: PDFFont, text: string) {
  try { font.encodeText(text.replace(/[\r\n\t]/g, " ")) }
  catch { throw new DocumentProblem("invalidPdf") }
}

export function wrap(value: string, font: PDFFont, size: number, width: number) {
  encodable(font, value)
  const lines: string[] = []
  let line = "", length = 0
  for (const token of value.replace(/\t/g, "    ").match(/\S+| +/g) || []) {
    const sizeOfToken = font.widthOfTextAtSize(token, size)
    if (length + sizeOfToken > width && line.trim()) {
      lines.push(line.trimEnd())
      line = ""
      length = 0
      if (!token.trim()) continue
    }
    if (sizeOfToken > width) {
      for (const ch of token) {
        const n = font.widthOfTextAtSize(ch, size)
        if (length + n > width) { lines.push(line); line = ""; length = 0 }
        line += ch
        length += n
      }
    } else { line += token; length += sizeOfToken }
  }
  lines.push(line)
  return lines
}

function pointSize(appearance?: string) {
  const sizes = [...(appearance || "").matchAll(/\/[^\s/]+\s+(\d*\.?\d+)\s+Tf\b/g)]
  return sizes.length ? Number(sizes[sizes.length - 1][1]) : undefined
}

// pdf-lib measures the full remainder and then removes words from its
// right end, which is expensive for long answers. Search from the left
// instead, keeping its strict width, whitespace and explicit line breaks.
// This is a display string only. The actual field keeps every character.
export function appearanceLines(value: string, font: PDFFont, size: number, width: number, height: number) {
  const row = font.heightAtSize(size)
  // The renderer places the baseline at the end of each row. Reserve
  // the Helvetica descent too, including the last row's selection box.
  const limit = Math.floor((height - .30 * size) / (row + row * .2))
  const lines: string[] = []
  for (let line of lineSplit(cleanText(value))) {
    do {
      if (lines.length >= limit) return
      const measure = (end: number) => font.widthOfTextAtSize(line.slice(0, end), size)
      let lo = 0, hi = Math.min(32, line.length)
      while (hi < line.length && measure(hi) < width) { lo = hi; hi = Math.min(hi * 2, line.length) }
      if (hi === line.length && measure(hi) < width) {
        lines.push(line)
        break
      }
      while (hi - lo > 1) {
        const mid = Math.floor((lo + hi) / 2)
        if (measure(mid) < width) lo = mid
        else hi = mid
      }
      while (lo && !/\s/.test(line[lo])) lo--
      if (!lo) {
        if (measure(line.length) > width) return
        lines.push(line)
        break
      }
      lines.push(line.slice(0, lo))
      line = line.slice(lo).trim()
    } while (true)
  }
  return lines.join("\n")
}

function innerBox(widget: PDFWidgetAnnotation) {
  const rotation = reduceRotation(widget.getAppearanceCharacteristics()?.getRotation())
  const box = adjustDimsForRotation(widget.getRectangle(), rotation)
  const inset = ((widget.getBorderStyle()?.getWidth() ?? 0) + 1) * 2
  return { width: box.width - inset, height: box.height - inset }
}

// A field can have more than one widget with different dimensions. A
// default size derived from an empty widget might clip a later edit.
export function updateTextAppearance(field: PDFTextField, value: string, font: PDFFont) {
  if (!value || field.isCombed()) return field.updateAppearances(font)
  const inherited = field.acroField.getDefaultAppearance()
  const inheritedSize = pointSize(inherited)
  let minimum = Infinity
  const widgets = field.acroField.getWidgets()
  requireValue(value.length * widgets.length <= 160_000, "limit")
  for (const widget of widgets) {
    const appearance = widget.getDefaultAppearance()
    const preferred = pointSize(appearance) ?? inheritedSize
    const { width, height } = innerBox(widget)
    requireValue(width > 0 && height > 0, "pdfFieldFit")
    const fits = (size: number) => field.isMultiline()
      ? appearanceLines(value, font, size, width, height) !== undefined
      : 1.45 * size <= height && font.widthOfTextAtSize(cleanText(value), size) <= width
    let size = preferred && preferred > 0 ? Math.min(36, preferred) : 11
    if (!fits(size)) {
      size = Math.min(Math.floor(size), 14)
      while (size >= 8 && !fits(size)) size--
      requireValue(size >= 8, "pdfFieldFit")
    }
    minimum = Math.min(minimum, size)
    if (appearance && size !== preferred) widget.setDefaultAppearance(appearance + " /" + font.name + " " + size + " Tf")
  }
  if (Number.isFinite(minimum) && inheritedSize !== minimum) {
    field.acroField.setDefaultAppearance((inherited || "") + " /" + font.name + " " + minimum + " Tf")
  }
  if (!field.isMultiline()) return field.updateAppearances(font)
  const raw = field.acroField.getValue()
  requireValue(raw, "verify")
  field.updateAppearances(font, (text, widget, font) => {
    const size = pointSize(widget.getDefaultAppearance()) ?? minimum
    const { width, height } = innerBox(widget)
    const display = appearanceLines(value, font, size, width, height)
    requireValue(display !== undefined, "pdfFieldFit")
    // Only pass line breaks to the synchronous appearance renderer. Always
    // restore the original /V before updating another widget or saving.
    try {
      text.acroField.setValue(PDFHexString.fromText(display))
      return defaultTextFieldAppearanceProvider(text, widget, font)
    } finally {
      text.acroField.setValue(raw)
    }
  })
}

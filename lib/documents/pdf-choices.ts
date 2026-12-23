import { selectedOptionIndices } from "./field-choice"
import {
  PDFArray, PDFDropdown, PDFName, PDFNumber, PDFOptionList, PDFRadioGroup,
  type PDFFont, type PDFField,
} from "pdf-lib"
import { DocumentProblem, requireValue, type FieldChoice } from "./model"

export type NativeChoice = PDFDropdown | PDFOptionList | PDFRadioGroup

export function isNativeChoice(field?: PDFField): field is NativeChoice {
  return field instanceof PDFDropdown || field instanceof PDFOptionList || field instanceof PDFRadioGroup
}

function distinct(values: string[]) {
  // Each display value occupies one line. Duplicate normalized labels,
  // control characters and invisible direction changes are ambiguous.
  return values.length > 0 && values.length <= 300 && values.every(value =>
    value.length > 0 && value.length <= 500 && value.trim() === value &&
    !/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060\u2066-\u2069\ufeff\ud800-\udfff]/u.test(value)) &&
    new Set(values.map(value => value.normalize("NFC"))).size === values.length
}

function sameIndices(field: PDFDropdown | PDFOptionList, indices: number[]) {
  const native = field.acroField.dict.lookup(PDFName.of("I"))
  if (!native) return true
  if (!(native instanceof PDFArray) || native.size() !== indices.length) return false
  return indices.every((index, n) => {
    const value = native.lookup(n)
    return value instanceof PDFNumber && value.asNumber() === index
  })
}

/** Only offer determinate choices. Unsupported forms keep their original
 * objects in the output, including their appearance and selection. */
export function inspectChoice(field: NativeChoice): { choice: FieldChoice; text: string } | undefined {
  try {
    if (field.isReadOnly()) return
    const menu = field instanceof PDFDropdown
    if (menu && (field.isEditable() || field.isMultiselect())) return
    const labels = field.getOptions()
    if (!distinct(labels) || labels.join("\n").length > 12_000) return
    const multiple = field instanceof PDFOptionList && field.isMultiselect()
    const canClear = !field.isRequired() && (!(field instanceof PDFRadioGroup) || field.isOffToggleable())
    let text: string
    if (field instanceof PDFRadioGroup) {
      const names = field.acroField.getOnValues().map(value => value.decodeText())
      if (!distinct(names) || names.includes("Off") || names.length !== labels.length ||
          labels.length !== field.acroField.getWidgets().length) return
      const state = field.acroField.getValue().decodeText()
      const selected = field.getSelected()
      if (state !== "Off" && (selected == null || !labels.includes(selected) || !names.includes(state))) return
      text = selected ?? ""
    } else {
      const entries = field.acroField.getOptions()
      const values = entries.map(entry => entry.value.decodeText())
      const options = field.acroField.dict.lookup(PDFName.of("Opt"))
      if (!(options instanceof PDFArray) || options.size() !== labels.length || !distinct(values)) return
      const raw = field.acroField.dict.lookup(PDFName.of("V"))
      const selected = field.getSelected()
      if ((raw && !selected.length && !(raw instanceof PDFArray && raw.size() === 0)) ||
          (raw instanceof PDFArray && raw.size() !== selected.length)) return
      if (selected.length > (multiple ? labels.length : 1) || new Set(selected).size !== selected.length) return
      const indices = selected.map(value => values.indexOf(value)).sort((a, b) => a - b)
      if (indices.includes(-1) || !sameIndices(field, indices)) return
      text = indices.map(index => labels[index]).join("\n")
    }
    return { choice: Object.freeze({
      kind: menu ? "menu" : field instanceof PDFRadioGroup ? "radio" : "list",
      labels: Object.freeze(labels), multiple, canClear, required: field.isRequired(),
    }), text }
  } catch { return }
}

export async function setChoice(field: NativeChoice, value: string, embed: () => Promise<PDFFont>) {
  const original = inspectChoice(field)
  requireValue(original, "protected")
  const indices = selectedOptionIndices(original.choice, value)
  if (field instanceof PDFRadioGroup) {
    if (indices.length) field.select(value)
    else field.clear()
    field.updateAppearances()
  } else {
    const labels = indices.map(i => original.choice.labels[i])
    const options = field.acroField.getOptions()
    const font = await embed()
    try {
      for (const line of field instanceof PDFOptionList ? original.choice.labels : labels) font.encodeText(line)
    } catch { throw new DocumentProblem("encoding") }
    // pdf-lib renders selected labels in the widget. For /Opt pairs, /V
    // stores the separate export values. Retain their original PDF objects
    // and numeric option order, including indices above nine.
    const dict = field.acroField.dict
    const preserveIndex = dict.has(PDFName.of("I"))
    if (labels.length) field.select(labels)
    else field.clear()
    field.updateAppearances(font)
    const native = indices.map(index => options[index].value)
    if (native.length) dict.set(PDFName.of("V"), native.length === 1 ? native[0] : dict.context.obj(native))
    else dict.delete(PDFName.of("V"))
    if (indices.length > 1 || (indices.length && preserveIndex)) dict.set(PDFName.of("I"), dict.context.obj(indices))
    else dict.delete(PDFName.of("I"))
  }
  requireValue(inspectChoice(field)?.text === value, "verify")
}

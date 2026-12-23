import { requireValue } from "./model"

export const FORM_FIELDS = 40
export const FORM_OPTIONS = 10
export const FIELD_TYPES = ["line", "area", "check", "menu", "radio", "list"] as const
export type FormKind = typeof FIELD_TYPES[number]
export type FormItem = Readonly<{
  kind: FormKind
  label: string
  required: boolean
  options: string
}>
export type PdfFormDraft = Readonly<{ title: string; fields: readonly FormItem[] }>
export type FormIssue = { index: number; error: "title" | "label" | "choices" | "duplicates" | "encoding" | "count" }

export function usesOptions(kind: FormKind) {
  return kind === "menu" || kind === "list" || kind === "radio"
}

export function newFormItem(kind: FormKind, label: string): FormItem {
  return { kind, label, required: false, options: "" }
}

export function formOptions(item: FormItem) {
  return usesOptions(item.kind) ? item.options.trim().split(/\r?\n/).map(value => value.trim()) : []
}

// Standard PDF fonts support WinAnsi. Reject control characters and invisible
// direction overrides. The writer verifies every actual glyph independently.
function printable(value: string) {
  return !/[^\x20-\x7e\xa0-\xff€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ]/u.test(value)
}

export function checkFormDraft(form: PdfFormDraft): FormIssue | undefined {
  if (!form?.title?.trim() || form.title.length > 72) return { index: -1, error: "title" }
  if (!printable(form.title)) return { index: -1, error: "encoding" }
  if (!form.fields.length || form.fields.length > FORM_FIELDS) return { index: -1, error: "count" }
  for (const [index, item] of form.fields.entries()) {
    if (!FIELD_TYPES.includes(item.kind) || !item.label.trim() || item.label.length > 90 ||
        typeof item.required !== "boolean") return { index, error: "label" }
    if (!printable(item.label)) return { index, error: "encoding" }
    if (!usesOptions(item.kind)) continue
    if (item.options.length > 600) return { index, error: "choices" }
    const options = formOptions(item)
    if (options.length < 2 || options.length > FORM_OPTIONS || options.some(value => !value || value.length > 46)) {
      return { index, error: "choices" }
    }
    if (options.some(value => !printable(value))) return { index, error: "encoding" }
    if (new Set(options.map(value => value.toLowerCase())).size !== options.length) return { index, error: "duplicates" }
  }
}

export function editFormItem(form: PdfFormDraft, index: number, patch: Partial<FormItem>): PdfFormDraft {
  requireValue(Number.isInteger(index) && form.fields[index])
  const fields = [...form.fields]
  fields[index] = { ...fields[index], ...patch }
  return { ...form, fields }
}

export function moveFormItem(form: PdfFormDraft, index: number, target: number | null): PdfFormDraft {
  requireValue(Number.isInteger(index) && form.fields[index])
  requireValue(target === null ? form.fields.length > 1 : Number.isInteger(target) && form.fields[target])
  const fields = [...form.fields]
  const [field] = fields.splice(index, 1)
  if (target !== null) fields.splice(target, 0, field)
  return { ...form, fields }
}

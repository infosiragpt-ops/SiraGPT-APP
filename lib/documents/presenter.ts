import { checkSpeakerText, DocumentProblem, MAX_DECK_NOTES, requireValue, type Changes, type EditableCopy } from "./model"
import type { PackageData } from "./xml-package"

/** Register after all the visible paragraphs of one slide. A note belongs to
 * its physical page. It must never appear among editable slide paragraphs. */
export function registerPresenter(pkg: PackageData, start: number, text: string, replace: (value: string) => void | Promise<void>) {
  if (start === pkg.targets.length || pkg.presenters.has(start) || pkg.notes.size + text.length > MAX_DECK_NOTES) {
    pkg.notes.unreviewed = true
    return
  }
  try { checkSpeakerText(text) }
  catch (error) {
    if (!(error instanceof DocumentProblem)) throw error
    pkg.notes.unreviewed = true
    return
  }
  pkg.notes.size += text.length
  for (let i = start; i < pkg.targets.length; i++) pkg.targets[i].block.speaker = start
  pkg.presenters.set(start, { text, replace })
}

export function presenterValues(pkg: PackageData) {
  if (!pkg.presenters.size) return
  return new Map(Array.from(pkg.presenters, ([id, { text }]) => [id, text]))
}

export async function applyPresenters(pkg: PackageData, changes: Changes) {
  let total = pkg.notes.size
  for (const [id, text] of changes) {
    const entry = pkg.presenters.get(id)
    requireValue(entry, "protected")
    checkSpeakerText(text)
    requireValue(entry.text !== text, "noContent")
    total += text.length - entry.text.length
  }
  requireValue(total <= MAX_DECK_NOTES, "limit")
  for (const [id, text] of changes) await pkg.presenters.get(id)!.replace(text)
}

export function verifyPresenters(source: PackageData, copy: PackageData, changes: Changes, indices?: number[]) {
  requireValue(source.presenters.size === copy.presenters.size && source.notes.unreviewed === copy.notes.unreviewed, "verify")
  for (const [id, { text }] of copy.presenters) {
    const original = indices?.[id] ?? id
    requireValue(source.presenters.has(original) && text === (changes.get(original) ?? source.presenters.get(original)?.text), "verify")
  }
}

/** Append one literal line to the current review, including any typed edits.
 * Use the full reference, not the quotation or destination, for duplicates.
 * The caller uses changeSpeaker for history and the whole-deck size bound. */
export function speakerCitation(current: string, reference: string) {
  requireValue(reference.trim() && !/[\r\n\t]/.test(reference), "invalidValue")
  if (current.split("\n").includes(reference)) return { status: "present" } as const
  const text = current ? current + "\n" + reference : reference
  try { checkSpeakerText(text) }
  catch (error) {
    if (error instanceof DocumentProblem && error.code === "limit") return { status: "limit" } as const
    throw error
  }
  return { status: "ready", text } as const
}

/** The whole file is attached, including hidden or uneditable note parts. */
export function hasPresenterContent(doc: EditableCopy, changes?: Changes) {
  if (doc.unreviewedNotes) return true
  for (const [index, text] of doc.speakerNotes ?? []) {
    if ((changes?.get(index) ?? text).trim()) return true
  }
  return false
}

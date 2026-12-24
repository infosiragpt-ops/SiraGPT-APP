import { boundary } from "./marks"
import { checkText, requireValue, type Changes, type TextBlock, type WordNote } from "./model"

export const MAX_COMMENT_CHARS = 2000
const MAX_PER_PARAGRAPH = 20
const MAX_COMMENTS = 200

/** Positions are offsets into the final text of this physical paragraph.
 * No fallback matching by phrase: even two equal sentences are independent. */
export function validateComments(
  blocks: readonly TextBlock[], changes: Changes,
  comments: ReadonlyMap<number, readonly WordNote[]>, allowDraft = false,
) {
  let count = 0
  for (const [index, notes] of comments) {
    const block = blocks[index]
    requireValue(Number.isSafeInteger(index) && block?.commentable && !block.protectedText, "protected")
    requireValue(notes.length && notes.length <= MAX_PER_PARAGRAPH && (count += notes.length) <= MAX_COMMENTS, "limit")
    const text = changes.get(index) ?? block.text
    let previous = 0
    for (const note of notes) {
      requireValue(note.start < note.end && boundary(text, note.start) && boundary(text, note.end) &&
        text.slice(note.start, note.end).trim() && !text.slice(note.start, note.end).includes("\n"), "commentAnchor")
      requireValue(note.start >= previous, "commentOverlap")
      previous = note.end
      requireValue(typeof note.text === "string" && !/[\r\t]/.test(note.text), "invalidValue")
      checkText(note.text, MAX_COMMENT_CHARS)
      requireValue(note.text.split("\n").length <= 40, "limit")
      requireValue(allowDraft || note.text.trim(), "commentEmpty")
    }
  }
}

export function hasEmptyComment(comments?: ReadonlyMap<number, readonly WordNote[]>) {
  if (comments) for (const notes of comments.values()) {
    if (notes.some(note => !note.text.trim())) return true
  }
  return false
}

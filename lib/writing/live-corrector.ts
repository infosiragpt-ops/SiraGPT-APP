/**
 * The automatic corrector of the message box: it corrects the word just
 * finished, as a phone keyboard does, and says so for a moment. Backspace right
 * after, or «Deshacer», brings back what was written, and it is not corrected
 * again. One per page, because there is one message box.
 */
import type { Correction } from "./correct"
import type { Language, Lexicon } from "./lexicon"

type Applied = { start: number; from: string; to: string }
export type WritingNotice = { from: string; to: string }
type Settings = { enabled: boolean; language?: Language; conversation: () => readonly string[] }

const KEPT = "sira:writing:kept"
const SHOWN_MS = 6000
const BOUNDARY = /[\s.,;:!?)]/
const lower = (word: string) => word.toLowerCase()

export class LiveCorrector {
  private settings: Settings = { enabled: false, conversation: () => [] }
  private engine: { lexicon: Lexicon; review: typeof import("./correct").reviewTyped } | null = null
  private loading = false
  private length = 0
  private pasted: [number, number] | null = null
  private applying = false
  /** A keyboard is still putting a word together (Android, Japanese): its text is not ours yet. */
  private composing = false
  private last: { changes: Applied[]; value: string; caret: number } | null = null
  /** The words finished before the page had a moment, each with the text up to it. */
  private waiting: { upTo: string }[] = []
  /** Words that this person writes so; and the ones they brought back in this message. */
  private kept: Set<string> | null = null
  private readonly here = new Set<string>()
  private notice: WritingNotice | null = null
  private timer: ReturnType<typeof setTimeout> | undefined
  private readonly listeners = new Set<() => void>()
  private readonly watched = new WeakSet<HTMLTextAreaElement>()

  constructor(private readonly load: () => Promise<{ lexicon: Lexicon; review: typeof import("./correct").reviewTyped } | null>) {}

  configure(settings: Settings) {
    this.settings = settings
    if (!settings.enabled) this.show(null)
  }

  /** The box got the focus: the words load now, never with the page. */
  prepare(box: HTMLTextAreaElement) {
    this.length = box.value.length
    if (!this.watched.has(box)) {
      this.watched.add(box)
      box.addEventListener("beforeinput", (event) => {
        const { last } = this
        if (event.inputType !== "deleteContentBackward" || !last || box.value !== last.value) return
        if (box.selectionStart !== last.caret || box.selectionEnd !== last.caret) return
        event.preventDefault()
        this.undo(box)
      })
      box.addEventListener("compositionstart", () => { this.composing = true })
      box.addEventListener("compositionend", () => { this.composing = false })
    }
    if (!this.settings.enabled || this.engine || this.loading) return
    this.loading = true
    void pause().then(this.load).then((engine) => { this.engine = engine }, () => undefined).finally(() => { this.loading = false })
  }

  /** The text of the box changed. */
  typed(box: HTMLTextAreaElement, inputType = "") {
    const { value, selectionStart: caret } = box
    const grown = value.length - this.length
    this.length = value.length
    if (value.length <= 1) this.forget()
    if (this.applying) return
    if (/^insertFrom/.test(inputType) || grown > 40) this.pasted = [Math.max(0, caret - grown), caret]
    else if (this.pasted && caret - grown <= this.pasted[0]) this.pasted = [this.pasted[0] + grown, this.pasted[1] + grown]
    if (inputType === "historyUndo") return this.broughtBack(box)
    if (!this.engine || !this.settings.enabled || grown !== 1 || caret !== box.selectionEnd) return
    if (!BOUNDARY.test(value[caret - 1] ?? "") || !/\p{L}/u.test(value[caret - 2] ?? "")) return
    // Once the page has taken the key; the person may have gone on writing after it.
    const word = { upTo: value.slice(0, caret) }
    this.waiting.push(word)
    setTimeout(() => {
      this.waiting = this.waiting.filter((one) => one !== word)
      const end = word.upTo.length
      if (!this.composing && box.selectionStart >= end && box.selectionStart === box.selectionEnd && box.value.startsWith(word.upTo)) this.apply(box, this.review(word.upTo + value.slice(caret), end), end)
    }, 0)
  }

  /** The message leaves: its last words are complete now. */
  finish(text: string): string {
    if (!this.engine || !this.settings.enabled) return text
    const out = this.review(text, text.length, true).reduceRight((done, { start, end, to }) => done.slice(0, start) + to + done.slice(end), text)
    this.forget()
    this.last = null
    this.show(null)
    return out
  }

  /** Another message begins. */
  private forget() {
    this.pasted = null
    this.here.clear()
  }

  undo(box: HTMLTextAreaElement) {
    const { last } = this
    if (!last) return
    this.last = null
    this.show(null)
    if (box.value !== last.value) return
    for (const change of [...last.changes].reverse()) this.replace(box, change.start, change.start + change.to.length, change.from)
    last.changes.forEach(({ from }) => this.keep(from))
  }

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  readonly current = () => this.notice

  private review(text: string, caret: number, ends = false): Correction[] {
    const { lexicon, review } = this.engine!
    const { language, conversation } = this.settings
    return review(text, caret, lexicon, { language, ends, pasted: this.pasted, keep: (word) => this.here.has(word) || this.keptWords().has(word) })
      // A name or a term that the conversation already uses is no slip.
      .filter(({ from }) => lexicon.known(lower(from)) || !conversation().some((said) => said.toLowerCase().includes(lower(from))))
  }

  private apply(box: HTMLTextAreaElement, found: Correction[], reviewed: number) {
    if (!found.length) return
    const before = box.value
    let moved = 0
    const changes = found.map(({ start, end, from, to }) => {
      const change = { start: start + moved, from, to }
      moved += to.length - (end - start)
      return change
    })
    for (const { start, end, to } of [...found].reverse()) this.replace(box, start, end, to)
    // The next words are looked for in the text as it is now.
    for (const word of this.waiting) if (word.upTo.length >= reviewed && before.startsWith(word.upTo)) word.upTo = box.value.slice(0, word.upTo.length + moved)
    this.last = { changes, value: box.value, caret: reviewed + moved }
    const { from, to } = found[found.length - 1]
    this.show({ from, to })
  }

  /** As if it were typed, so that the browser can undo it. */
  private replace(box: HTMLTextAreaElement, start: number, end: number, text: string) {
    const { selectionStart, scrollTop } = box
    const caret = selectionStart >= end ? selectionStart + text.length - (end - start) : selectionStart
    this.applying = true
    try {
      box.setSelectionRange(start, end)
      const wanted = box.value.slice(0, start) + text + box.value.slice(end)
      if (document.activeElement !== box || !document.execCommand?.("insertText", false, text) || box.value !== wanted) {
        box.setRangeText(wanted, 0, box.value.length, "end")
        box.dispatchEvent(new Event("input", { bubbles: true }))
      }
      box.setSelectionRange(caret, caret)
      box.scrollTop = scrollTop
    } finally {
      this.applying = false
      this.length = box.value.length
    }
  }

  /** The person undid it with the keyboard. */
  private broughtBack(box: HTMLTextAreaElement) {
    const { last } = this
    const back = last?.changes.filter(({ start, from }) => box.value.slice(start, start + from.length) === from) ?? []
    if (!last || !back.length) return
    back.forEach(({ from }) => this.keep(from))
    // The browser leaves the word selected: the next key would take its place.
    const caret = last.caret + box.value.length - last.value.length
    box.setSelectionRange(caret, caret)
    this.last = null
    this.show(null)
  }

  private keep(word: string) {
    const written = lower(word)
    this.here.add(written)
    // «esta» is brought back here; «kaeso» is how they write it.
    if (this.engine?.lexicon.known(written)) return
    const kept = this.keptWords().add(written)
    try { localStorage.setItem(KEPT, JSON.stringify([...kept].slice(-300))) } catch { /* private browsing */ }
  }

  private keptWords(): Set<string> {
    if (!this.kept) {
      try { this.kept = new Set(JSON.parse(localStorage.getItem(KEPT) || "[]") as string[]) } catch { this.kept = new Set() }
    }
    return this.kept
  }

  private show(notice: WritingNotice | null) {
    clearTimeout(this.timer)
    if (notice) this.timer = setTimeout(() => this.show(null), SHOWN_MS)
    if (notice === this.notice) return
    this.notice = notice
    this.listeners.forEach((listener) => listener())
  }
}

const pause = () => new Promise<void>((done) => {
  if (typeof requestIdleCallback === "function") requestIdleCallback(() => done(), { timeout: 300 })
  else setTimeout(done, 16)
})

async function loadEngine() {
  if (typeof DecompressionStream === "undefined") return null
  const [{ reviewTyped }, { Lexicon }, response] = await Promise.all([
    import("./correct"), import("./lexicon"), fetch(new URL("./lexicon.bin", import.meta.url)),
  ])
  if (!response.ok || !response.body) return null
  const bytes = await new Response(response.body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer()
  return { lexicon: await Lexicon.read(bytes, pause), review: reviewTyped }
}

export const writingCorrector = new LiveCorrector(loadEngine)

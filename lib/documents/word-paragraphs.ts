import { MAX_BLOCKS, changeRuns, requireValue, validateWordTabs, type Changes, type Mark, type TextBlock, type WordAction, type WordNote } from "./model"
import { all, first, setRuns, WORD } from "./xml-package"

type Line = { text: string; marks: Mark[]; notes: WordNote[] }
type Position = { index: number; location: string; line?: Line }

/** A break adds a physical w:p and shifts subsequent paragraph numbers in
 * the main part only. Retain source indices for changes, including after
 * skipped fields and tables. Headers and footers number their own bodies. */
export function paragraphPlan(blocks: readonly TextBlock[], changes: Changes,
  marks: ReadonlyMap<number, readonly Mark[]>, comments: ReadonlyMap<number, readonly WordNote[]>,
  actions: ReadonlyMap<number, WordAction>) {
  if (!Array.from(changes.values()).some(value => value.includes("\n"))) return null
  let added = 0
  const order: Position[] = []
  const splits = new Map<number, Line[]>()
  for (const [index, block] of blocks.entries()) {
    const location = () => block.kind === "paragraph" ? String(Number(block.location) + added) : block.location
    const text = changes.get(index)
    if (!text?.includes("\n")) { order.push({ index, location: location() }); continue }
    requireValue(block.splitParagraphs && !actions.has(index), "invalidValue")
    const intervals = marks.get(index) ?? []
    const notes = comments.get(index) ?? []
    const lines: Line[] = []
    let start = 0
    for (const value of text.split("\n", MAX_BLOCKS + 1)) {
      if (lines.length) requireValue(blocks.length + ++added <= MAX_BLOCKS, "limit")
      const end = start + value.length
      const line = { text: value,
        marks: intervals.filter(m => start < end && m.start < end && m.end > start).map(m => ({
          start: Math.max(m.start - start, 0), end: Math.min(m.end, end) - start, style: m.style,
        })),
        notes: notes.filter(n => n.start >= start && n.end <= end).map(n => ({
          start: n.start - start, end: n.end - start, text: n.text,
        })),
      }
      order.push({ index, location: location(), line })
      lines.push(line)
      start = end + 1
    }
    splits.set(index, lines)
  }
  return { order, splits }
}

// Only direct, simple body runs have passed trackableParagraph at this point.
// Even there, section, layout and list breaks need their own Word operations.
export function simpleBody(p: Element) {
  return p.parentElement?.localName === "body" && p.parentElement.namespaceURI === WORD &&
    !["sectPr", "numPr", "framePr", "pageBreakBefore", "outlineLvl"].some(key => first(p, WORD, key))
}

function create(parent: Element, local: string) {
  return parent.ownerDocument.createElementNS(WORD, (parent.prefix ? parent.prefix + ":" : "") + local)
}

function setText(node: Element, text: string) {
  node.textContent = text
  if (/^\s|\s$/.test(text)) node.setAttributeNS("http://www.w3.org/XML/1998/namespace", "xml:space", "preserve")
}

/** Split after styling. Reuse complete runs and copy only direct run
 * properties at a boundary. New paragraphs use the document's body defaults.
 * Never clone paragraph IDs, section breaks, fields or a paragraph mark. */
export function splitParagraph(p: Element, lines: readonly Line[], budget: { remaining: number },
  groups: Map<Element, readonly WordNote[]>) {
  requireValue(simpleBody(p), "invalidValue")
  const fragment = p.ownerDocument.createDocumentFragment()
  const paragraphs = [p]
  let current = p
  for (const node of all(p, WORD, "t")) {
    const run = node.parentElement!
    requireValue(run?.localName === "r" && run.parentElement === p, "protected")
    const pieces = (node.textContent ?? "").split("\n")
    if (p !== current) current.appendChild(run)
    if (pieces.length === 1) continue
    const props = first(run, WORD, "rPr")
    if (props) {
      const cost = props.outerHTML.length * (pieces.length - 1)
      requireValue(cost <= 1_000_000 && (budget.remaining -= cost) >= 0, "limit")
    }
    setText(node, pieces[0])
    for (let i = 1; i < pieces.length; i++) {
      current = create(p, "p")
      const next = create(p, "r")
      if (props) next.appendChild(props.cloneNode(true))
      const text = create(p, "t")
      setText(text, pieces[i])
      next.appendChild(text)
      current.appendChild(next)
      fragment.appendChild(current)
      paragraphs.push(current)
    }
  }
  requireValue(paragraphs.length === lines.length, "verify")
  p.parentNode!.insertBefore(fragment, p.nextSibling)
  for (const [i, line] of lines.entries()) if (line.notes.length) groups.set(paragraphs[i], line.notes)
}

/** Paragraph tab stops are formatting. Inline tabs, positional tabs and
 * Word's native hyphens each occupy one character in the editing surface. */
export function inlineWordControls(p: Element) {
  return all(p, WORD, "*").filter(node => {
    if (["noBreakHyphen", "softHyphen", "ptab"].includes(node.localName)) return true
    if (node.localName !== "tab") return false
    const parent = node.parentElement
    const props = parent?.parentElement
    return !(parent?.namespaceURI === WORD && parent.localName === "tabs" &&
      props?.namespaceURI === WORD && props.localName === "pPr" && props.parentElement === p)
  })
}

function character(node: Element) {
  if (node.localName === "noBreakHyphen") return "\u2011"
  if (node.localName === "softHyphen") return "\u00ad"
  return node.textContent || ""
}

function replaceSpan(nodes: Element[], value: string, left?: Element, right?: Element) {
  if (nodes.length) setRuns(nodes, value)
  else if (value) {
    // Between two adjacent controls, or at an edge. Inherit the containing
    // run's formatting without changing any of the control's attributes.
    const anchor = right ?? left!
    const node = create(anchor, "t")
    setText(node, value)
    if (right) right.before(node)
    else anchor.after(node)
  }
}

function replaceSegment(nodes: Element[], value: string, left?: Element, right?: Element) {
  const hyphens = nodes.filter(item => item.localName !== "t")
  if (!hyphens.length) return replaceSpan(nodes, value, left, right)
  const parts = value.split(/([\u2011\u00ad])/, 2 * hyphens.length + 2)
  if (parts.length === 2 * hyphens.length + 1 && hyphens.every((item, i) => parts[2 * i + 1] === character(item)) &&
    !nodes.some(item => item.localName === "t" && /[\u2011\u00ad]/.test(character(item)))) {
    // Even a complete rewrite on both sides must keep the original native
    // separator in its own run, not reassign it to a neighbouring style.
    let start = 0, part = 0
    for (const [i, item] of nodes.entries()) if (item === hyphens[part]) {
      replaceSpan(nodes.slice(start, i), parts[2 * part++], left, item)
      start = i + 1
      left = item
    }
    replaceSpan(nodes.slice(start), parts[2 * part], left, right)
    return
  }
  // The edit itself changes the hyphens. Include them in the text diff so
  // no removed character survives as an extra XML node rendering in Word.
  const original = nodes.map(character)
  const next = changeRuns(original, value)
  next.forEach((text, i) => {
    if (text === original[i]) return
    const item = nodes[i]
    if (item.localName === "t") setText(item, text)
    else {
      const t = create(item, "t")
      setText(t, text)
      item.replaceWith(t)
    }
  })
}

export function controlledParagraph(p: Element, controls: Element[], texts: Element[]) {
  if (controls.length > 512 || texts.length > 2048) return
  if (["pPrChange", "rPrChange", "vanish", "webHidden", "specVanish"].some(tag => first(p, WORD, tag))) return
  const spans: Element[][] = [[]]
  const tabs: Element[] = []
  let seen = 0, control = 0
  for (const child of Array.from(p.children)) {
    if (child.namespaceURI !== WORD) return
    if (child.localName === "pPr" && child === p.firstElementChild) continue
    if (child.localName !== "r") return
    for (const item of Array.from(child.children)) {
      if (item.namespaceURI !== WORD) return
      if (item.localName === "rPr" && item === child.firstElementChild) continue
      if (item.children.length) return
      if (item === controls[control]) {
        if (item.textContent) return
        control++
        if (item.localName === "tab" || item.localName === "ptab") {
          tabs.push(item)
          spans.push([])
          continue
        }
      } else if (item === texts[seen] && !/[\t\r\n]/.test(item.textContent || "")) seen++
      else return
      spans[spans.length - 1].push(item)
    }
  }
  if (seen !== texts.length || control !== controls.length) return
  const text = spans.map(nodes => nodes.map(character).join("")).join("\t")
  return { text, fixedTabs: tabs.length || undefined, replace(next: string) {
    const values = validateWordTabs(tabs.length, next)
    spans.forEach((nodes, i) => replaceSegment(nodes, values[i], tabs[i - 1], tabs[i]))
  } }
}

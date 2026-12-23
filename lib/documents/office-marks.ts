import { requireValue, type Emphasis, type Mark } from "./model"
import { segments } from "./marks"
import { DRAW, WORD, first } from "./xml-package"

const properties = ["rStyle", "rFonts", "b", "bCs", "i", "iCs", "caps", "smallCaps", "strike", "dstrike", "outline",
  "shadow", "emboss", "imprint", "noProof", "snapToGrid", "vanish", "webHidden", "color", "spacing", "w", "kern",
  "position", "sz", "szCs", "highlight", "u", "effect", "bdr", "shd", "fitText", "vertAlign", "rtl", "cs", "em",
  "lang", "eastAsianLayout", "specVanish", "oMath", "rPrChange"]
const wordProperties = { bold: "b", italic: "i", underline: "u", highlight: "highlight" }

function create(owner: Element, tag: string) {
  return owner.ownerDocument.createElementNS(owner.namespaceURI, owner.prefix ? owner.prefix + ":" + tag : tag)
}

export function supportsEmphasis(nodes: Element[]) {
  return nodes.length > 0 && nodes.length <= 512 && nodes.every(node => {
    const run = node.parentElement
    return run && run.localName === "r" && run.namespaceURI === node.namespaceURI &&
      (run.namespaceURI === WORD || run.namespaceURI === DRAW) && !first(run, WORD, "rPrChange") &&
      Array.from(run.children).every(child =>
        child === node || (child.localName === "rPr" && child.namespaceURI === run.namespaceURI))
  })
}

function styleRun(run: Element, styles: Set<Emphasis>) {
  if (!styles.size) return
  const ns = run.namespaceURI!
  let props = first(run, ns, "rPr")
  if (!props) {
    props = create(run, "rPr")
    run.insertBefore(props, run.firstChild)
  }
  for (const style of styles) {
    const name = wordProperties[style]
    if (ns === DRAW) {
      requireValue(style !== "highlight", "unsupported")
      props.setAttribute(name, style === "underline" ? "sng" : "1")
      continue
    }
    let tag = first(props, WORD, name)
    if (!tag) {
      tag = create(props, name)
      const position = properties.indexOf(name)
      const next = Array.from(props.children).find(child => properties.indexOf(child.localName) > position)
      props.insertBefore(tag, next ?? null)
    }
    tag.setAttributeNS(WORD, (run.prefix || "w") + ":val",
      style === "underline" ? "single" : style === "highlight" ? "yellow" : "1")
  }
}

function hasStyle(run: Element, style: Emphasis) {
  const ns = run.namespaceURI!
  const properties = first(run, ns, "rPr")
  if (!properties) return false
  const name = wordProperties[style]
  if (ns === DRAW) return properties.getAttribute(name) === (style === "underline" ? "sng" : "1")
  const value = first(properties, WORD, name)?.getAttributeNS(WORD, "val")
  return value === (style === "underline" ? "single" : style === "highlight" ? "yellow" : "1")
}

/** Split only the native r/t runs that intersect the selection. The rest of
 * the paragraph (links, bookmarks, styles, fields) is never reconstructed. */
export function applyEmphasis(nodes: Element[], marks: readonly Mark[], budget: { remaining: number }, boundaries: readonly number[] = []) {
  requireValue(supportsEmphasis(nodes), "unsupported")
  let offset = 0
  for (const node of nodes) {
    const text = node.textContent || ""
    const run = node.parentElement!
    const parts = segments(text.length, marks, offset, boundaries)
    offset += text.length
    if (parts.length < 2 && !parts.some(part => part.styles.size)) continue
    if (parts.length === 1) {
      styleRun(run, parts[0].styles)
      continue
    }
    // Bound the work before cloning. Copy properties only, never the full
    // original text for every chunk of a heavily marked paragraph.
    const props = first(run, run.namespaceURI!, "rPr")
    if (props) {
      const cost = props.outerHTML.length * (parts.length - 1)
      requireValue(cost <= 1_000_000 && (budget.remaining -= cost) >= 0, "limit")
    }
    const fragment = run.ownerDocument.createDocumentFragment()
    for (const { start, end, styles } of parts) {
      const next = run.cloneNode(false) as Element
      if (props) next.appendChild(props.cloneNode(true))
      const cell = node.cloneNode(false) as Element
      const piece = text.slice(start, end)
      cell.textContent = piece
      if (node.namespaceURI === WORD && /^\s|\s$/.test(piece)) {
        cell.setAttributeNS("http://www.w3.org/XML/1998/namespace", "xml:space", "preserve")
      }
      next.appendChild(cell)
      styleRun(next, styles)
      fragment.appendChild(next)
    }
    run.replaceWith(fragment)
  }
}

// The exported ZIP must be reopened and every requested character must
// actually be covered by the intended native style.
export function verifyEmphasis(nodes: Element[], marks: readonly Mark[]) {
  let offset = 0
  for (const node of nodes) {
    const end = offset + (node.textContent || "").length
    for (const mark of marks) {
      if (end > offset && mark.start < end && mark.end > offset) {
        requireValue(hasStyle(node.parentElement!, mark.style), "verify")
      }
    }
    offset = end
  }
  for (const mark of marks) requireValue(mark.end <= offset, "verify")
}

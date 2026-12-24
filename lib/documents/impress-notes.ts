import { MAX_SPEAKER_CHARS, requireValue } from "./model"
import { registerPresenter } from "./presenter"
import { all, attribute, first, type PackageData } from "./xml-package"

const BASE = "urn:oasis:names:tc:opendocument:xmlns:"
const TEXT = BASE + "text:1.0"
const DRAW = BASE + "drawing:1.0"
const P = BASE + "presentation:1.0"
const SVG = BASE + "svg-compatible:1.0"
const namespaces = 'xmlns:presentation="' + P + '" xmlns:draw="' + DRAW + '" xmlns:text="' + TEXT + '" xmlns:svg="' + SVG + '"'

function line(text: string) {
  return "<text:p>" + text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/^ +| {2,}| +$/g, s => '<text:s text:c="' + s.length + '"/>')
    .replace(/\t/g, "<text:tab/>") + "</text:p>"
}

export function notesMarkup(text: string) {
  return '<presentation:notes ' + namespaces + '><draw:frame presentation:class="notes" presentation:style-name="Main-notes" presentation:user-transformed="true" ' +
    'svg:x="1.9cm" svg:y="12cm" svg:width="15.2cm" svg:height="10cm"><draw:text-box>' +
    text.split("\n").map(line).join("") + '</draw:text-box></draw:frame></presentation:notes>'
}

function inspectBox(box: Element) {
  const paragraphs = Array.from(box.children)
  if (paragraphs.length > 300) return
  const lines: string[] = []
  let remaining = MAX_SPEAKER_CHARS
  for (const para of paragraphs) {
    if (para.localName !== "p" || para.namespaceURI !== TEXT) return
    const span = first(para, TEXT, "span")
    if (span && (span.parentElement !== para || para.childNodes.length !== 1)) return
    const output: string[] = []
    for (const node of Array.from((span || para).childNodes)) {
      if (node.nodeType === 3) output.push(node.textContent || "")
      else {
        const el = node as Element
        if (el.namespaceURI !== TEXT || el.hasChildNodes()) return
        if (el.localName === "tab") output.push("\t")
        else if (el.localName === "line-break") output.push("\n")
        else if (el.localName === "s") {
          const count = Number(attribute(el, TEXT, "c") || 1)
          if (!Number.isInteger(count) || count < 1 || count > remaining) return
          output.push(" ".repeat(count))
        } else return
      }
      remaining -= output[output.length - 1].length
      if (remaining < 0) return
    }
    lines.push(output.join(""))
  }
  return { paragraphs, text: lines.join("\n") }
}

export function impressNotes(pkg: PackageData, page: Element, start: number) {
  const notes = all(page, P, "notes")
  const frames = notes.length ? all(notes[0], DRAW, "frame").filter(f => attribute(f, P, "class") === "notes") : []
  const box = frames[0] && first(frames[0], DRAW, "text-box")
  const body = box && inspectBox(box)
  if (notes.length && (!body || notes.length !== 1 || frames.length !== 1 || notes[0].parentElement !== page ||
    frames[0].parentElement !== notes[0] || box.parentElement !== frames[0] || attribute(frames[0], P, "visibility") === "hidden")) {
    pkg.notes.unreviewed = true
    return
  }
  if (box && notes.length && all(notes[0], TEXT, "p").some(p => !box.contains(p) && p.textContent?.trim())) pkg.notes.unreviewed = true
  registerPresenter(pkg, start, body?.text || "", text => {
    const node = new DOMParser().parseFromString(notesMarkup(text), "application/xml")
    const fresh = first(node, DRAW, "text-box")
    requireValue(fresh && !first(node, "*", "parsererror"), "verify")
    if (!body) page.appendChild(page.ownerDocument.importNode(node.documentElement, true))
    else {
      frames[0].removeAttributeNS(P, "placeholder")
      const lines = Array.from(fresh.children)
      for (const [i, source] of lines.entries()) {
        const dest = body.paragraphs[i]
        if (!dest) box.appendChild(page.ownerDocument.importNode(source, true))
        else {
          const wrapper = first(dest, TEXT, "span") || dest
          wrapper.replaceChildren(...Array.from(source.childNodes, n => page.ownerDocument.importNode(n, true)))
        }
      }
      for (const p of body.paragraphs.slice(lines.length)) p.remove()
    }
    pkg.changed.add("content.xml")
  })
}

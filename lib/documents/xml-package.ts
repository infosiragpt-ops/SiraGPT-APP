import type JSZip from "jszip"
import { boundedWorkbookZip } from "@/lib/xlsx-client"
import { changeRuns, DocumentProblem, MAX_BLOCKS, MAX_CHARS, requireValue, type TextBlock } from "./model"

export const WORD = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
export const DRAW = "http://schemas.openxmlformats.org/drawingml/2006/main"
export const PPT = "http://schemas.openxmlformats.org/presentationml/2006/main"
export const XL = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
export const RID = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
export const REL = "http://schemas.openxmlformats.org/package/2006/relationships"

// Some DOMs resolve named entries across the entire live collection on
// each length lookup. Snapshot in document order with a single length read.
export function snapshotElements(elements: HTMLCollection) {
  return Array.from({ length: elements.length }, (_, i) => elements[i])
}

export function all(root: Element | XMLDocument, ns: string, tag: string) {
  return snapshotElements(root.getElementsByTagNameNS(ns, tag))
}
export function first(root: Element | XMLDocument, ns: string, tag: string) {
  return root.getElementsByTagNameNS(ns, tag).item(0)
}
export function attribute(el: Element, ns: string, name: string) {
  return el.getAttributeNS(ns, name) ?? ""
}
export function hasAncestor(el: Element, ns: string, names: string[]) {
  for (let parent = el.parentElement; parent; parent = parent.parentElement) {
    if (parent.namespaceURI === ns && names.includes(parent.localName)) return true
  }
  return false
}

export function setRuns(nodes: Element[], text: string, reviewed?: readonly string[]) {
  const original = nodes.map(node => node.textContent || "")
  const values = reviewed ?? changeRuns(original, text)
  requireValue(values.length === original.length && values.join("") === text, "verify")
  values.forEach((value, i) => {
    if (value === original[i]) return
    nodes[i].textContent = value
    if (/^\s|\s$/.test(value) && nodes[i].namespaceURI !== DRAW) {
      nodes[i].setAttributeNS("http://www.w3.org/XML/1998/namespace", "xml:space", "preserve")
    }
  })
}

export type SlideRef = { part: string; id: string; first: number; node: Element }
type Target = { block: TextBlock; runs?: Element[]; paragraph?: Element; replace: (value: string, asFormula?: boolean, reviewed?: readonly string[]) => void }
export type PackageData = Awaited<ReturnType<typeof openPackage>>

export async function openPackage(bytes: ArrayBuffer, purpose?: "presentation" | "epub") {
  // Reuse the ZIP directory, stream expansion and spreadsheet work guards.
  // Do not use the preview fallback here: it intentionally removes drawings.
  let zip: JSZip
  try { zip = await boundedWorkbookZip(bytes, "copy") }
  catch (e) { throw new DocumentProblem((e as { code?: string }).code === "XLSX_PREVIEW_LIMIT_EXCEEDED" ? "limit" : "invalid") }
  const documents = new Map<string, XMLDocument>()
  const declarations = new Map<string, string>()
  const changed = new Set<string>()
  const chartBooks: string[] = []
  const targets: Target[] = []
  const slideRefs: SlideRef[] = []
  const presenters = new Map<number, { text: string; replace: (value: string) => void | Promise<void> }>()
  const notes = { unreviewed: false, size: 0 }
  let characters = 0, elements = 0, skipped = 0, blankCells = 0

  const readString = async (name: string) => {
    const file = zip.file(name)
    requireValue(file)
    const contents = await file.async("uint8array")
    try { return new TextDecoder("utf-8", { fatal: true }).decode(contents) }
    catch { throw new DocumentProblem("encoding") }
  }
  const xml = async (name: string) => {
    const cached = documents.get(name)
    if (cached) return cached
    let value = await readString(name)
    requireValue(value.length <= 6_000_000, "limit")
    // EPUB 2 and 3 export tools can declare one of these XHTML doctypes.
    // Strip it BEFORE parsing. Never ask a parser to resolve an external DTD.
    if (purpose === "epub" && /\.(?:x?html?|xht)$/i.test(name)) {
      const declaration = /^(?:\s*<\?xml\s[^?]*\?>)?\s*(<!DOCTYPE html(?: PUBLIC "-\/\/W3C\/\/DTD XHTML 1\.1\/\/EN" "http:\/\/www\.w3\.org\/TR\/xhtml11\/DTD\/xhtml11\.dtd")?>)/.exec(value)
      if (declaration) {
        declarations.set(name, declaration[1] + "\n")
        value = value.slice(declaration[0].length)
      }
    }
    requireValue(!/<!DOCTYPE|<!ENTITY|<\?xml-stylesheet|[\u0000-\u0008]/i.test(value), "unsafe")
    for (const token of value.matchAll(/<[^/!?]/g)) {
      if (token && ++elements > 220_000) throw new DocumentProblem("limit")
    }
    const doc = new DOMParser().parseFromString(value, "application/xml")
    requireValue(!doc.getElementsByTagName("parsererror").length)
    documents.set(name, doc)
    return doc
  }

  const names = Object.keys(zip.files).filter(name => !zip.files[name].dir)
  const seen = new Set<string>()
  for (const name of names) {
    const key = name.normalize("NFC").toLowerCase()
    requireValue(!seen.has(key))
    seen.add(key)
    if (purpose === "presentation" && /^ppt\/embeddings\/[\p{L}\p{N}_. -]{1,120}\.xlsx$/u.test(name)) {
      chartBooks.push(name)
      continue
    }
    requireValue(!/(?:^|\/)(?:activex|embeddings|externallinks|macrosheets|scripts|basic|_xmlsignatures|vbaproject|vbadata|connections\.xml|querytables|meta-inf\/(?:documentsignatures|macrosignatures))\b/.test(key), "unsafe")
    if (key === "[content_types].xml") {
      requireValue(!/macroEnabled|vbaProject|digital-signature/i.test(await readString(name)), "unsafe")
    }
    if (key.endsWith(".rels")) {
      const rels = await xml(name)
      requireValue(rels.documentElement.namespaceURI === REL)
      for (const rel of all(rels, REL, "Relationship")) {
        const type = rel.getAttribute("Type") || ""
        const target = rel.getAttribute("Target") || ""
        requireValue(!/oleObject|vbaProject|attachedTemplate|externalLink|activeX|digital-signature|aFChunk/i.test(type), "unsafe")
        // Preserve inert, ordinary hyperlinks. Never load remote images,
        // templates, workbooks or other linked resources in this editor.
        if (rel.getAttribute("TargetMode")?.toLowerCase() === "external" || /^[a-z]+:|^[/\\]{2}/i.test(target)) {
          requireValue(type.endsWith("/hyperlink") && /^(https?:\/\/|mailto:)/i.test(target), "unsafe")
        }
      }
    }
  }

  function createPart(name: "word/comments.xml" | "word/footnotes.xml" | "word/_rels/document.xml.rels", ns: string, root: string) {
    requireValue(!seen.has(name.toLowerCase()) && !documents.has(name), "protected")
    const types = documents.get("[Content_Types].xml")
    requireValue(types)
    const doc = types.implementation.createDocument(ns, root, null)
    documents.set(name, doc)
    changed.add(name)
    return doc
  }
  const add = (name: string, block: TextBlock, replace: Target["replace"], runs?: Element[], paragraph?: Element) => {
    const deleted = block.revision?.reduce((n, item) => n + (item.kind === "delete" ? item.text.length : 0), 0) ?? 0
    requireValue(targets.length < MAX_BLOCKS && (characters += block.text.length + deleted) <= MAX_CHARS, "limit")
    targets.push({ block, runs, paragraph, replace: (value, asFormula, reviewed) => { replace(value, asFormula, reviewed); changed.add(name) } })
  }
  async function build(odf: boolean) {
    for (const name of changed) {
      const doc = documents.get(name)
      requireValue(doc)
      const data = (declarations.get(name) ?? "") + new XMLSerializer().serializeToString(doc)
      zip.file(name, data, { createFolders: false, compression: "DEFLATE" })
    }
    // ODF requires the first part to be mimetype, stored without compression.
    if (odf) requireValue(names[0] === "mimetype", "invalid")
    const result = await zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" })
    return result
  }

  return { zip, changed, xml, readString, names, chartBooks, targets, slideRefs, presenters, notes, add, createPart, build,
    skip: (reason?: "empty-cell") => { skipped++; if (reason === "empty-cell") blankCells++ },
    get skipped() { return skipped }, get blankCells() { return blankCells } }
}

/** Follow relationship ids instead of assuming physical slide or worksheet
 * numbering matches what the author sees. */
export async function orderedParts(pkg: PackageData, main: "ppt/presentation.xml" | "xl/workbook.xml") {
  const [folder, file] = main.split("/")
  const ppt = folder === "ppt"
  const doc = await pkg.xml(main)
  const relations = await pkg.xml(folder + "/_rels/" + file + ".rels")
  const paths = new Map<string, string>()
  for (const rel of all(relations, REL, "Relationship")) {
    const type = rel.getAttribute("Type")
    if (type !== RID + (ppt ? "/slide" : "/worksheet")) continue
    const id = rel.getAttribute("Id") || ""
    const target = rel.getAttribute("Target") || ""
    const path = target.startsWith("/") ? target.slice(1) : folder + "/" + target
    requireValue(id && !paths.has(id) && (ppt ? /^ppt\/slides\/[^/]+\.xml$/ : /^xl\/worksheets\/[^/]+\.xml$/).test(path))
    paths.set(id, path)
  }
  const visited = new Set<string>()
  return all(doc, ppt ? PPT : XL, ppt ? "sldId" : "sheet").map((element, index) => {
    const path = paths.get(attribute(element, RID, "id"))
    requireValue(path && !visited.has(path), "unsupported")
    visited.add(path)
    return { path, element, index }
  })
}

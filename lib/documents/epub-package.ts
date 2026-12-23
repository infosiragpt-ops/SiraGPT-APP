import { DocumentProblem, mime, requireValue } from "./model"
import { all, attribute, openPackage } from "./xml-package"

const ROOT = "urn:oasis:names:tc:opendocument:xmlns:container"
export const OPF = "http://www.idpf.org/2007/opf"
export const DC = "http://purl.org/dc/elements/1.1/"
export const XHTML = "http://www.w3.org/1999/xhtml"
export const NCX = "http://www.daisy.org/z3986/2005/ncx/"
export const OPS = "http://www.idpf.org/2007/ops"
const XML = "http://www.w3.org/XML/1998/namespace"
const HTML_TYPE = "application/xhtml+xml"
const NAV_TYPE = "application/x-dtbncx+xml"
const IMG_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"])
const MIME_TYPES = new Set([HTML_TYPE, NAV_TYPE, "text/css", ...IMG_TYPES])
const MAX_PARTS = 800
const MAX_SPINE = 250
type Item = { path: string; type: string; nav: boolean }
const unsafe = (value: unknown) => requireValue(value, "unsafe")
export function checkBook(value: unknown): asserts value {
  requireValue(value, "invalidEpub")
}

export function direct(root: Element, ns: string, tag: string) {
  return Array.from(root.children).filter(node => node.namespaceURI === ns && node.localName === tag)
}
export function single(root: Element, ns: string, tag: string) {
  const nodes = direct(root, ns, tag)
  checkBook(nodes.length === 1)
  return nodes[0]
}
const attr = (node: Element, key: string) => node.getAttribute(key) ?? ""

function decoded(value: string) {
  let text
  try { text = decodeURIComponent(value) } catch { throw new DocumentProblem("invalidEpub") }
  unsafe(!/[\\/?#:%\u0000-\u001f\u007f-\u009f]/.test(text))
  return text
}

/** Resolve only relative OCF resource references, never an OS path or URL. */
export function resolvePart(base: string, href: string) {
  checkBook(href && href.length <= 2048 && href.trim() === href)
  const [relative, anchor, extra] = href.split("#")
  unsafe(extra === undefined && !relative.startsWith("/"))
  const parts = base ? base.split("/") : []
  if (relative) {
    parts.pop()
    for (const segment of relative.split("/")) {
      const name = decoded(segment)
      if (name === ".") continue
      if (name === "..") {
        unsafe(parts.length)
        parts.pop()
      } else {
        checkBook(name && name.trim() === name)
        parts.push(name)
      }
    }
  }
  checkBook(parts.length)
  return { path: parts.join("/"), id: anchor ? decoded(anchor) : "" }
}

function validateCss(css: string) {
  // Conservative text-and-image profile. Keep unsupported styles out of
  // generated copies rather than rewriting paths in an unknown stylesheet.
  const plain = css.replace(/\/\*[\s\S]*?\*\//g, "")
  unsafe(!/\\|@(?:import|namespace|font-face)|(?:url|image|image-set|expression|src)\s*\(|behavior\s*:|-moz-binding|javascript\s*:|[\u0000-\u0008]/i.test(plain))
}

function header(bytes: ArrayBuffer) {
  const type = mime("epub")
  const view = new DataView(bytes)
  checkBook(bytes.byteLength >= 38 + type.length &&
    view.getUint32(0, true) === 0x04034b50 && view.getUint16(8, true) === 0 &&
    view.getUint16(26, true) === 8 && view.getUint16(28, true) === 0 &&
    new TextDecoder().decode(bytes.slice(30, 38 + type.length)) === "mimetype" + type)
}

const XHTML_TAGS = new Set((
  "html head title meta link style body section nav article header footer aside main hgroup div p " +
  "h1 h2 h3 h4 h5 h6 address blockquote pre ol ul li dl dt dd figure figcaption hr " +
  "span a abbr acronym b bdi bdo big br cite code em i kbd mark q rp rt ruby s samp small strong sub sup " +
  "time tt u var wbr del ins dfn img table caption colgroup col tr th td thead tfoot tbody center font strike"
).split(" "))

function inspectXml(doc: XMLDocument) {
  const ids = new Set<string>()
  const depth = new WeakMap<Element, number>()
  for (const element of Array.from(doc.getElementsByTagName("*"))) {
    const level = (element.parentElement ? depth.get(element.parentElement) ?? 0 : 0) + 1
    requireValue(level <= 96, "limit")
    depth.set(element, level)
    const id = attr(element, "id")
    if (id) {
      checkBook(!ids.has(id))
      ids.add(id)
    }
    unsafe(!attribute(element, XML, "base"))
    for (const field of Array.from(element.attributes)) {
      unsafe(!/^on/i.test(field.localName) && !/^(?:srcdoc|srcset|poster|background|action|formaction|data|ping|manifest|codebase|archive)$/i.test(field.localName))
      if (field.localName === "style") validateCss(field.value)
    }
  }
  return ids
}

function inspectHtml(doc: XMLDocument, path: string, resources: Map<string, Item>) {
  const root = doc.documentElement
  checkBook(root.namespaceURI === XHTML && root.localName === "html")
  single(root, XHTML, "head")
  single(root, XHTML, "body")
  for (const node of Array.from(doc.getElementsByTagName("*"))) {
    const tag = node.localName
    unsafe(node.namespaceURI === XHTML && XHTML_TAGS.has(tag))
    if (tag === "style") validateCss(node.textContent ?? "")
    if (tag === "meta" && node.hasAttribute("http-equiv")) {
      unsafe(/^(?:Content-Type|Content-Style-Type)$/i.test(attr(node, "http-equiv")))
    }
    if (tag === "img") {
      const src = resolvePart(path, attr(node, "src"))
      unsafe(IMG_TYPES.has(resources.get(src.path)?.type || ""))
    } else unsafe(!node.hasAttribute("src"))
    if (tag === "link") {
      const target = resolvePart(path, attr(node, "href"))
      unsafe(attr(node, "rel") === "stylesheet" && resources.get(target.path)?.type === "text/css")
    } else if (tag === "a" && node.hasAttribute("href")) {
      const href = attr(node, "href")
      if (/^(?:https?:\/\/|mailto:)/i.test(href)) {
        unsafe(!/[\u0000-\u0020\\\u007f]/.test(href))
        try {
          const url = new URL(href)
          unsafe(!url.username && !url.password)
        } catch { throw new DocumentProblem("unsafe") }
      } else {
        checkBook(resources.has(resolvePart(path, href).path))
      }
    } else unsafe(!node.hasAttribute("href"))
  }
}

function imageHeader(type: string, bytes: Uint8Array) {
  const magic = (...expected: number[]) => expected.every((value,i) => value === bytes[i])
  if (type === "image/png") return magic(137,80,78,71,13,10,26,10)
  if (type === "image/jpeg") return magic(255,216,255)
  if (type === "image/gif") return magic(71,73,70,56)
  if (type === "image/webp") return magic(82,73,70,70) && new TextDecoder().decode(bytes.slice(8,12)) === "WEBP"
  return false
}

export function modified() {
  return new Date().toISOString().replace(/\.\d+Z$/, "Z")
}

export async function openEpub(bytes: ArrayBuffer) {
  header(bytes)
  const pkg = await openPackage(bytes, "epub")
  const names = new Set(pkg.names)
  requireValue(names.size <= MAX_PARTS, "limit")
  requireValue(!pkg.names.some(name => /^META-INF\/(?:encryption|rights|signatures)\.xml$/i.test(name)), "protected")
  checkBook(pkg.names[0] === "mimetype" && (await pkg.readString("mimetype")) === mime("epub"))
  const container = await pkg.xml("META-INF/container.xml")
  const root = container.documentElement
  inspectXml(container)
  checkBook(root.namespaceURI === ROOT && root.localName === "container")
  const ref = single(single(root, ROOT, "rootfiles"), ROOT, "rootfile")
  checkBook(attr(ref, "media-type") === "application/oebps-package+xml")
  const opf = resolvePart("", attr(ref, "full-path")).path
  const book = await pkg.xml(opf)
  inspectXml(book)
  const publication = book.documentElement
  const version = attr(publication, "version")
  checkBook(publication.namespaceURI === OPF && publication.localName === "package" &&
    (version === "2.0" || version === "3.0"))
  const metadata = single(publication, OPF, "metadata")
  const titles = direct(metadata, DC, "title")
  const identifier = attr(publication, "unique-identifier")
  checkBook(titles.length && titles[0].textContent?.trim() && !titles[0].children.length &&
    identifier && direct(metadata, DC, "identifier").some(node => node.id === identifier && node.textContent?.trim()) &&
    direct(metadata, DC, "language").some(node => node.textContent?.trim()))
  const meta = direct(metadata, OPF, "meta")
  const updated = meta.filter(node => attr(node, "property") === "dcterms:modified" && !node.hasAttribute("refines"))
  checkBook(version === "2.0" || updated.length === 1)
  unsafe(!meta.some(node => attr(node, "property") === "rendition:layout" && node.textContent?.trim() === "pre-paginated"))
  unsafe(!direct(metadata, OPF, "link").length)

  const items = new Map<string, Item>(), resources = new Map<string, Item>()
  const manifest = single(publication, OPF, "manifest")
  for (const node of direct(manifest, OPF, "item")) {
    const id = attr(node, "id")
    const properties = attr(node, "properties").split(/\s+/)
    const { path, id: fragment } = resolvePart(opf, attr(node, "href"))
    const type = attr(node, "media-type")
    checkBook(id && !fragment && !items.has(id) && names.has(path) && !resources.has(path))
    unsafe(MIME_TYPES.has(type) && !properties.some(value => ["scripted", "remote-resources", "svg", "mathml"].includes(value)))
    const item = { path, type, nav: properties.includes("nav") }
    if (item.nav) checkBook(item.type === HTML_TYPE)
    items.set(id, item)
    resources.set(path, item)
  }
  const fixed = new Set(["META-INF/container.xml", "META-INF/com.apple.ibooks.display-options.xml", "mimetype", opf])
  for (const path of names) unsafe(fixed.has(path) !== resources.has(path))
  const spine = single(publication, OPF, "spine")
  const chapters = direct(spine, OPF, "itemref").map(node => {
    const item = items.get(attr(node, "idref"))
    checkBook(item && item.type === HTML_TYPE && !attr(node, "properties").includes("rendition:layout-pre-paginated"))
    return item.path
  })
  checkBook(chapters.length && new Set(chapters).size === chapters.length)
  requireValue(chapters.length <= MAX_SPINE, "limit")
  const toc = attr(spine, "toc")
  if (toc || version === "2.0") checkBook(items.get(toc)?.type === NAV_TYPE)
  const navigation = new Set([...resources.values()].filter(item => item.nav).map(item => item.path))
  if (version === "3.0") checkBook(navigation.size === 1)
  for (const item of all(book, OPF, "reference")) {
    const { path } = resolvePart(opf, attr(item, "href"))
    checkBook(resources.has(path))
    if (attr(item, "type") === "toc") navigation.add(path)
  }

  const pages = new Map<string, XMLDocument>(), ids = new Map<string, Set<string>>()
  const ncx = new Map<string, XMLDocument>()
  for (const { path, type } of resources.values()) {
    if (type === HTML_TYPE || type === NAV_TYPE) {
      const doc = await pkg.xml(path)
      ids.set(path, inspectXml(doc))
      if (type === NAV_TYPE) {
        checkBook(doc.documentElement.namespaceURI === NCX && doc.documentElement.localName === "ncx")
        for (const node of all(doc, NCX, "content")) {
          checkBook(resources.has(resolvePart(path, attr(node, "src")).path))
        }
        ncx.set(path, doc)
      } else {
        inspectHtml(doc, path, resources)
        if (version === "3.0" && resources.get(path)?.nav) {
          checkBook(all(doc, XHTML, "nav").some(node => attribute(node, OPS, "type").split(/\s+/).includes("toc")))
        }
        pages.set(path, doc)
      }
    } else if (type === "text/css") validateCss(await pkg.readString(path))
    else unsafe(imageHeader(type, await pkg.zip.file(path)!.async("uint8array")))
  }
  for (const path of navigation) checkBook(pages.has(path))
  return { pkg, opf, title: titles[0], updated: updated[0], chapters, pages, ids, ncx, navigation }
}

export type Epub = Awaited<ReturnType<typeof openEpub>>

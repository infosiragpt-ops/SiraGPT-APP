import {
  changeRuns, checkChanges, checkText, MAX_SOURCE_BYTES, mime, requireValue, type EditableCopy, type TextBlock,
} from "./model"
import { all, attribute, hasAncestor } from "./xml-package"
import { checkBook, direct, modified, NCX, openEpub, OPS, resolvePart, single, XHTML, type Epub } from "./epub-package"

const inline = new Set(("span abbr acronym b bdi bdo big cite em i kbd mark q s samp small strong sub sup " +
  "time tt u var dfn font strike").split(" "))
const editable = new Set(["h1","h2","h3","h4","h5","h6","p","li","td","th","figcaption","caption","dt","dd","blockquote"])
const excluded = ["nav", "pre", "code", "del", "ins", "a", "ruby", "rt", "rp"]
const titlePage = (body: Element, node: Element) => {
  if (node.localName !== "h1") return false
  for (let parent = node.parentElement; parent; parent = parent.parentElement) {
    if (attribute(parent, OPS, "type").split(/\s+/).includes("titlepage") ||
        (parent.getAttribute("class") ?? "").split(/\s+/).includes("titlepage")) return true
    if (parent === body) break
  }
  return false
}
function protectedNode(node: Element) {
  return node.hasAttribute("hidden") || node.getAttribute("aria-hidden") === "true" ||
    /(?:display\s*:\s*none|visibility\s*:\s*hidden)/i.test(node.getAttribute("style") ?? "")
}

/** Keep inline nodes, links, whitespace and IDs in their original package
 * part. Complex containers (images, links, annotations) remain read-only. */
function textRuns(node: Element) {
  if (protectedNode(node)) return null
  const parts: Text[] = []
  const walker = node.ownerDocument.createTreeWalker(node, 1 | 4 | 8)
  let current: Node | null
  while ((current = walker.nextNode())) {
    if (current.nodeType === 3 || current.nodeType === 4) parts.push(current as Text)
    else if (!inline.has((current as Element).localName) || protectedNode(current as Element)) return null
  }
  const values = parts.map(part => part.data)
  const text = values.join("")
  checkText(text)
  return {
    text,
    replace(next: string) {
      if (!parts.length) { node.appendChild(node.ownerDocument.createTextNode(next)); return }
      const split = changeRuns(values, next)
      requireValue(split.join("") === next, "verify")
      parts.forEach((part, i) => { part.data = split[i] })
    },
  }
}

type Mirror = { path: string; node: Element }
function navigationLabels(book: Epub) {
  const labels = new Map<string, Mirror[]>()
  const titles: Mirror[] = []
  function link(base: string, href: string, node: Element) {
    const { path, id } = resolvePart(base, href)
    checkBook(book.pages.has(path) && (!id || book.ids.get(path)?.has(id)))
    const key = path + "#" + id
    const targets = labels.get(key) ?? []
    targets.push({ path: base, node })
    labels.set(key, targets)
  }
  for (const path of book.navigation) {
    const doc = book.pages.get(path)!
    const toc = all(doc, XHTML, "nav").find(node => attribute(node, OPS, "type").split(/\s+/).includes("toc"))
    const root = toc ?? single(doc.documentElement, XHTML, "body")
    for (const node of all(root, XHTML, "a")) {
      const href = node.getAttribute("href")
      if (href) link(path, href, node)
    }
    for (const node of [...all(doc, XHTML, "title"), ...all(root, XHTML, "h1")]) titles.push({ path, node })
  }
  for (const [path, doc] of book.ncx) {
    for (const child of all(doc, NCX, "docTitle")) titles.push({ path, node: single(child, NCX, "text") })
    for (const point of all(doc, NCX, "navPoint")) {
      const href = single(point, NCX, "content").getAttribute("src")
      checkBook(href)
      for (const label of direct(point, NCX, "navLabel")) link(path, href, single(label, NCX, "text"))
    }
  }
  return { labels, titles }
}

function mirror(book: Epub, targets: readonly Mirror[], before: string, after: string) {
  for (const { path, node } of targets) {
    const text = textRuns(node)
    if (text && text.text.trim() === before.trim()) {
      text.replace(after)
      book.pkg.changed.add(path)
    }
  }
}

async function inspect(bytes: ArrayBuffer) {
  const book = await openEpub(bytes)
  const { labels, titles } = navigationLabels(book)
  const { pkg } = book
  const title = book.title.textContent!
  checkText(title)
  pkg.add(book.opf, { text: title, location: "0", kind: "header" }, next => {
    requireValue(next.trim(), "invalidValue")
    book.title.textContent = next
    mirror(book, titles, title, next)
  })

  for (const [index, path] of book.chapters.entries()) {
    if (book.navigation.has(path)) continue
    const doc = book.pages.get(path)!
    const body = single(doc.documentElement, XHTML, "body")
    const firstHeading = all(body, XHTML, "*").find(node => /^h[1-6]$/.test(node.localName))
    const anchors = new Set<string>()
    let position = 0
    for (const node of all(body, XHTML, "*")) {
      if (!editable.has(node.localName)) continue
      if (hasAncestor(node, XHTML, excluded)) { pkg.skip(); continue }
      const heading = /^h[1-6]$/.test(node.localName)
      let hidden = false
      const links: Mirror[] = []
      for (let parent: Element | null = node; parent; parent = parent.parentElement) {
        if (protectedNode(parent)) hidden = true
        // An index destination belongs to the first heading of that section,
        // even when a later section repeats the exact same title.
        if (heading && parent.id && !anchors.has(parent.id)) {
          anchors.add(parent.id)
          links.push(...(labels.get(path + "#" + parent.id) ?? []))
        }
        if (parent === body) break
      }
      const runs = hidden ? null : textRuns(node)
      if (!runs) { pkg.skip(); continue }
      const { text } = runs
      if (node === firstHeading) {
        links.push(...(labels.get(path + "#") ?? []))
        for (const target of all(doc, XHTML, "title")) links.push({ path, node: target })
      }
      // Pandoc EPUB 2 emits a single title heading directly under body.
      const front = index === 0 && node === firstHeading && node.parentElement === body &&
        node.localName === "h1" && node.classList.contains("title") && /(?:^|\/)title[_-]?page\.x?html?$/i.test(path)
      if ((front || titlePage(body, node)) && text.trim() === title.trim()) {
        titles.push({ path, node }, ...links)
        continue
      }
      const block: TextBlock = {
        text, kind: heading ? "header" : "paragraph", location: (index + 1) + " · " + (++position),
      }
      pkg.add(path, block, next => {
        if (heading) requireValue(next.trim(), "invalidValue")
        runs.replace(next)
        mirror(book, links, text, next)
      })
    }
  }
  return book
}

export async function editEpub(input: ArrayBuffer): Promise<EditableCopy> {
  const bytes = input.slice(0)
  const original = await inspect(bytes)
  const { targets, skipped } = original.pkg
  const blocks = targets.map(({ block }) => Object.freeze(block))
  const order = original.chapters
  return {
    format: "epub", blocks, skipped,
    async save(changes) {
      const edits = new Map(changes)
      checkChanges(blocks, edits)
      const draft = await inspect(bytes)
      for (const [i, value] of edits) draft.pkg.targets[i].replace(value)
      if (draft.updated) {
        draft.updated.textContent = modified()
        draft.pkg.changed.add(draft.opf)
      }
      const result = await draft.pkg.build(true)
      requireValue(result.byteLength <= MAX_SOURCE_BYTES, "limit")
      const copy = await inspect(result)
      requireValue(copy.chapters.length === order.length &&
        order.every((path, i) => copy.chapters[i] === path) &&
        copy.pkg.targets.length === blocks.length && copy.pkg.skipped === skipped, "verify")
      for (const [index, { block }] of copy.pkg.targets.entries()) {
        const before = blocks[index]
        requireValue(block.text === (edits.get(index) ?? before.text) &&
          block.kind === before.kind && block.location === before.location, "verify")
      }
      return new Blob([result], { type: mime("epub") })
    },
  }
}

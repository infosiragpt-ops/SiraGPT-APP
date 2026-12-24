import { requireValue, type TextBlock, type WordLayout } from "./model"
import { all, attribute, first, REL, RID, WORD, type PackageData } from "./xml-package"
import { MAX_LAYOUTS, validateLayout } from "./word-outline"

const main = "word/document.xml"
const styleFile = "word/styles.xml"
const relFile = "word/_rels/document.xml.rels"
const styleType = "application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"

// CT_PPr order matters. Do not append an outline after the paragraph-mark
// properties, and never reorder a template's existing children.
const order = ("pStyle keepNext keepLines pageBreakBefore framePr widowControl numPr suppressLineNumbers pBdr " +
  "shd tabs suppressAutoHyphens kinsoku wordWrap overflowPunct topLinePunct autoSpaceDE autoSpaceDN bidi " +
  "adjustRightInd snapToGrid spacing ind contextualSpacing mirrorIndents suppressOverlap jc textDirection " +
  "textAlignment textboxTightWrap outlineLvl divId cnfStyle rPr sectPr pPrChange").split(" ")
const complex = new Set(["framePr", "numPr", "sectPr", "pPrChange"])
const names = new Set(["pStyle", "keepNext", "pageBreakBefore", "spacing", "jc", "outlineLvl"])

function child(node: Element | null | undefined, key: string) {
  if (node) return Array.from(node.children).find(c => c.namespaceURI === WORD && c.localName === key)
}

function value(node: Element | null | undefined, key: string) {
  const item = child(node, key)
  return item && attribute(item, WORD, "val")
}

function outlineLevel(raw: string | undefined) {
  return raw && /^[0-9]$/.test(raw) ? raw === "9" ? 0 : Number(raw) + 1 : undefined
}

function simpleProperties(props: Element | undefined) {
  if (!props) return true
  let position = -1
  for (const tag of Array.from(props.children)) {
    const at = order.indexOf(tag.localName)
    if (tag.namespaceURI !== WORD || at <= position || complex.has(tag.localName) ||
        (names.has(tag.localName) && tag.children.length)) return false
    position = at
  }
  return value(props, "outlineLvl") === undefined || outlineLevel(value(props, "outlineLvl")) !== undefined
}

type Styles = {
  native: Map<number, string>
  levels: Map<string, number>
  options: readonly number[]
  unsafe: Set<string>
}

async function stylesOf(pkg: PackageData): Promise<Styles> {
  const native = new Map<number, string>()
  const levels = new Map<string, number>()
  const unsafe = new Set<string>()
  const empty = { native, levels, unsafe, options: [] }
  if (!pkg.zip.file(styleFile) || !pkg.zip.file(relFile)) return empty
  const rels = all(await pkg.xml(relFile), REL, "Relationship").filter(r => r.getAttribute("Type") === RID + "/styles")
  const overrides = all(await pkg.xml("[Content_Types].xml"), "*", "Override")
    .filter(el => el.getAttribute("PartName") === "/" + styleFile)
  if (rels.length !== 1 || !["styles.xml", "/" + styleFile].includes(rels[0].getAttribute("Target") || "") ||
    overrides.length !== 1 || overrides[0].getAttribute("ContentType") !== styleType) return empty
  const root = (await pkg.xml(styleFile)).documentElement
  if (root.namespaceURI !== WORD || root.localName !== "styles") return empty
  const ids = new Map<string, Element>()
  const candidates = new Map<number, string[]>()
  for (const item of Array.from(root.children)) {
    if (item.namespaceURI !== WORD || item.localName !== "style") continue
    const id = attribute(item, WORD, "styleId")
    if (!id || id.length > 128) continue
    if (ids.has(id)) { unsafe.add(id); continue }
    ids.set(id, item)
    if (attribute(item, WORD, "type") !== "paragraph") { unsafe.add(id); continue }
    if (["vanish", "webHidden", "specVanish", "numPr", "framePr", "sectPr", "pPrChange", "rPrChange"]
      .some(key => first(item, WORD, key))) unsafe.add(id)
    const name = value(item, "name") || ""
    const heading = /^(?:heading|t[ií]tulo)\s*([1-9])$/i.exec(name.trim())
    const level = outlineLevel(value(child(item, "pPr"), "outlineLvl")) ?? (heading && Number(heading[1]))
    if (level != null) levels.set(id, level)
    // A custom style can be part of the outline without becoming the
    // default style for other paragraphs at the same level.
    if (!heading || Number(heading[1]) !== level || !level || level > 6) continue
    const list = candidates.get(level) ?? []
    list.push(id)
    candidates.set(level, list)
  }
  // Never apply a numbered, hidden, cyclic or ambiguous style through a
  // basedOn chain. Some producers reference an implicit Normal.
  for (const id of ids.keys()) {
    if (unsafe.has(id)) continue
    const seen = new Set<string>()
    let cursor: string | undefined = id
    while (cursor) {
      if (!ids.has(cursor) && cursor === "Normal") break
      if (!ids.has(cursor) || unsafe.has(cursor) || seen.has(cursor) || seen.size >= 20) {
        unsafe.add(id)
        break
      }
      seen.add(cursor)
      cursor = value(ids.get(cursor), "basedOn")
    }
  }
  for (const [level, list] of candidates) {
    if (list.length === 1 && !unsafe.has(list[0])) native.set(level, list[0])
  }
  return { native, levels, unsafe, options: Object.freeze([...native.keys()].sort((a, b) => a - b)) }
}

export async function readWordLayout(pkg: PackageData) {
  const styles = await stylesOf(pkg)
  function describe(p: Element, writable: boolean): TextBlock["wordParagraph"] {
    if (p.parentElement?.namespaceURI !== WORD || p.parentElement.localName !== "body") return
    const props = child(p, "pPr")
    const id = value(props, "pStyle")
    const named = id && id.length <= 128 ? id : undefined
    const level = outlineLevel(value(props, "outlineLvl")) ?? (named ? styles.levels.get(named) : undefined) ?? 0
    const editable = writable && simpleProperties(props) && (!id || !!named && !styles.unsafe.has(id))
    return { editable, level, style: named, nativeLevels: styles.options }
  }
  return { styles, describe }
}

function ensure(parent: Element, key: string) {
  const exists = child(parent, key)
  if (exists) return exists
  const node = parent.ownerDocument.createElementNS(WORD, (parent.prefix || "w") + ":" + key)
  const before = key === "pPr" ? parent.firstElementChild :
    Array.from(parent.children).find(e => order.indexOf(e.localName) > order.indexOf(key))
  parent.insertBefore(node, before || null)
  return node
}

function set(node: Element, name: string, v: string | number) {
  node.setAttributeNS(WORD, (node.prefix || "w") + ":" + name, String(v))
}

function put(props: Element, key: string, v: string | number) {
  set(ensure(props, key), "val", v)
}

function apply(props: Element, spec: WordLayout, styles: Styles) {
  if (spec.level !== undefined) {
    const native = styles.native.get(spec.level)
    if (native) put(props, "pStyle", native)
    else if (spec.level === 0) {
      const current = value(props, "pStyle")
      if (current && styles.levels.get(current)) child(props, "pStyle")?.remove()
    }
    put(props, "outlineLvl", spec.level ? spec.level - 1 : 9)
  }
  if (spec.align !== undefined) put(props, "jc", spec.align)
  if (spec.pageBreak !== undefined) put(props, "pageBreakBefore", Number(spec.pageBreak))
  if (spec.keepNext !== undefined) put(props, "keepNext", Number(spec.keepNext))
  if (spec.line !== undefined || spec.after !== undefined) {
    const spacing = ensure(props, "spacing")
    if (spec.line !== undefined) {
      set(spacing, "line", spec.line)
      set(spacing, "lineRule", "auto")
    }
    if (spec.after !== undefined) {
      spacing.removeAttributeNS(WORD, "afterLines")
      spacing.removeAttributeNS(WORD, "afterAutospacing")
      set(spacing, "after", spec.after * 20)
    }
  }
}

export async function writeWordLayout(pkg: PackageData, layouts: ReadonlyMap<number, WordLayout>) {
  requireValue(layouts.size <= MAX_LAYOUTS, "limit")
  const styles = await stylesOf(pkg)
  const expected = new Map<number, string | undefined>()
  for (const [index, spec] of layouts) {
    const target = pkg.targets[index]
    requireValue(Number.isInteger(index) && target?.paragraph, "invalidValue")
    validateLayout(target.block, spec)
    const props = ensure(target.paragraph, "pPr")
    apply(props, spec, styles)
    expected.set(index, value(props, "pStyle"))
  }
  pkg.changed.add(main)
  return expected
}

/** Verify after ZIP serialization and reopening, using the original
 * paragraph's index even if a preceding change inserted new lines. */
export function verifyWordLayout(p: Element, spec: WordLayout, style: string | undefined) {
  const props = child(p, "pPr")
  requireValue(props && simpleProperties(props) && value(props, "pStyle") === style, "verify")
  if (spec.level !== undefined) requireValue(outlineLevel(value(props, "outlineLvl")) === spec.level, "verify")
  if (spec.align !== undefined) requireValue(value(props, "jc") === spec.align, "verify")
  if (spec.pageBreak !== undefined) requireValue(value(props, "pageBreakBefore") === String(Number(spec.pageBreak)), "verify")
  if (spec.keepNext !== undefined) requireValue(value(props, "keepNext") === String(Number(spec.keepNext)), "verify")
  const spacing = child(props, "spacing")
  if (spec.line !== undefined) requireValue(spacing && attribute(spacing, WORD, "line") === String(spec.line) &&
    attribute(spacing, WORD, "lineRule") === "auto", "verify")
  if (spec.after !== undefined) requireValue(spacing && attribute(spacing, WORD, "after") === String(spec.after * 20) &&
    !spacing.hasAttributeNS(WORD, "afterLines") && !spacing.hasAttributeNS(WORD, "afterAutospacing"), "verify")
}

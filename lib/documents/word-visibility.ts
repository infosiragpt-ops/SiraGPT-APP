import { all, attribute, first, WORD, type PackageData } from "./xml-package"

const flags = ["vanish", "webHidden"]
const off = /^(0|off|false)$/i
export type VisibleWordText = (p: Element, texts: Element[]) => string | undefined

function child(parent: Element | undefined | null, name: string) {
  if (parent) return Array.from(parent.children).find(el => el.namespaceURI === WORD && el.localName === name)
}

function value(parent: Element | undefined, name: string) {
  const el = child(parent, name)
  return el && attribute(el, WORD, "val")
}

// Hide a run if either visibility flag applies. An explicit false on the
// run overrides that flag alone. Neither a hidden style in the gallery nor
// a hidden paragraph/cell end marker conceals the actual text.
function visibility(props?: Element, inherited = 0) {
  if (!props) return inherited
  for (const [i, name] of flags.entries()) {
    const setting = value(props, name)
    if (setting !== undefined) inherited = off.test(setting) ? inherited & ~(1 << i) : inherited | (1 << i)
  }
  return inherited
}

export async function wordVisibility(pkg: PackageData): Promise<VisibleWordText> {
  const styles = new Map<string, { base?: string; hidden: number }>()
  const defaults = new Map<string, string>()
  let documentFlags = 0
  if (pkg.zip.file("word/styles.xml")) {
    const doc = await pkg.xml("word/styles.xml")
    documentFlags = visibility(child(first(doc, WORD, "rPrDefault"), "rPr"))
    for (const style of all(doc, WORD, "style")) {
      const type = attribute(style, WORD, "type"), id = attribute(style, WORD, "styleId")
      if (!id || (type !== "paragraph" && type !== "character")) continue
      if (/^(1|on|true)$/i.test(attribute(style, WORD, "default"))) defaults.set(type, id)
      styles.set(id, { base: value(style, "basedOn"), hidden: visibility(child(style, "rPr")) })
    }
  }
  // Resolve only known inherited flags, once per style. If styles disagree,
  // keep the content out of editable ranges until a run overrides the flag.
  const inherited = new Map<string, number>()
  function resolve(id?: string) {
    if (!id || !styles.has(id)) return 0
    const cached = inherited.get(id)
    if (cached !== undefined) return cached
    let hidden = 0, next: string | undefined = id
    const seen = new Set<string>()
    while (next && !seen.has(next) && seen.size < 20) {
      seen.add(next)
      const style = styles.get(next)
      if (!style) break
      hidden |= style.hidden
      next = style.base
    }
    inherited.set(id, hidden)
    return hidden
  }
  const styled = documentFlags || [...styles.values()].some(style => style.hidden)
  // Undefined means the native text can be used unchanged. An empty
  // string excludes a fully hidden or ambiguous paragraph.
  return (p, texts) => {
    if (!styled && !flags.some(name => first(p, WORD, name))) return
    const base = documentFlags | resolve(value(child(p, "pPr"), "pStyle") ?? defaults.get("paragraph"))
    if (!texts.length && (base || resolve(defaults.get("character")))) return ""
    const hidden = new Set<Element>()
    for (const run of all(p, WORD, "r")) {
      const props = child(run, "rPr")
      const mask = base | resolve(value(props, "rStyle") ?? defaults.get("character"))
      if (visibility(props, mask)) hidden.add(run)
    }
    if (!hidden.size) return
    // Preserve the visible portion of a simple mixed paragraph as read-only.
    // Avoid flattening content controls, field results or revision markup.
    if (Array.from(p.children).some(el => el.namespaceURI !== WORD || !["pPr", "r", "hyperlink"].includes(el.localName)) ||
      ["fldChar", "instrText", "p", "tab", "ptab", "softHyphen", "noBreakHyphen", "br", "drawing", "object"].some(tag => first(p, WORD, tag))) return ""
    return texts.filter(t => t.parentElement && !hidden.has(t.parentElement)).map(t => t.textContent).join("")
  }
}

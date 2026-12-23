import { registerCodeGuid } from "./codebook-guid"

export type Category = Readonly<{
  guid: string
  name: string
  description: string
  parent?: string
  color?: string
  codable?: false
}>

const refi = "urn:QDA-XML:codebook:1.0"
const xmlns = "http://www.w3.org/2000/xmlns/"
const schema = "http://www.w3.org/2001/XMLSchema-instance"

function compatible(ok: unknown): asserts ok {
  if (!ok) throw new Error("invalidBook")
}

function attributes(element: Element, allowed: readonly string[]) {
  for (const attr of element.attributes) {
    if (attr.namespaceURI === xmlns) continue
    if (element.localName === "CodeBook" && attr.namespaceURI === schema && attr.localName === "schemaLocation") continue
    compatible(!attr.namespaceURI && allowed.includes(attr.name))
  }
}

function children(parent: Element, allowed: readonly string[]) {
  const elements: Element[] = []
  for (const node of parent.childNodes) {
    if (node.nodeType === 8) continue
    if (node.nodeType === 1) {
      const element = node as Element
      compatible(element.namespaceURI === refi && allowed.includes(element.localName))
      elements.push(element)
    } else compatible(node.nodeType === 3 && !node.textContent?.trim())
  }
  return elements
}

/** Decode just the REFI-QDA code hierarchy. Do not flatten unknown structures
 * (e.g. sets) or guess whether a category is a group. No schema is fetched. */
export function readHierarchy(xml: string, maximum: number) {
  compatible(!/<!DOCTYPE|<!ENTITY|<\?xml-stylesheet/i.test(xml))
  const encoding = /^<\?xml\s[^?]*\bencoding\s*=\s*["']([^"']+)["']/i.exec(xml)
  compatible(!encoding || /^utf-?8$/i.test(encoding[1]))
  const document = new DOMParser().parseFromString(xml, "application/xml")
  const root = document.documentElement
  compatible(!document.doctype && !document.getElementsByTagName("parsererror").length &&
    children(document.documentElement, ["Codes"]).length === 1 &&
    root.localName === "CodeBook" && root.namespaceURI === refi)
  compatible(Array.from(document.childNodes).every(node => node.nodeType === 1 || node.nodeType === 8))
  attributes(root, ["origin"])
  const container = root.firstElementChild!
  attributes(container, [])
  const codes: Category[] = []
  const ids = new Set<string>()

  function visit(node: Element, depth: number, parent?: string) {
    compatible(depth < 24 && codes.length < maximum)
    attributes(node, ["guid", "name", "color", "isCodable"])
    const guid = node.getAttribute("guid"), name = node.getAttribute("name")
    const value = node.getAttribute("isCodable"), color = node.getAttribute("color")
    compatible(guid && name && value && ["true", "false", "1", "0"].includes(value))
    registerCodeGuid(ids, guid)
    compatible(color === null || /^#[\da-f]{6}$/i.test(color))
    const parts = children(node, ["Description", "Code"])
    const detail = parts[0]?.localName === "Description" ? parts.shift() : undefined
    if (detail) {
      attributes(detail, [])
      compatible(Array.from(detail.childNodes).every(item => [3, 4, 8].includes(item.nodeType)))
    }
    codes.push({
      guid, name, description: detail?.textContent ?? "",
      ...(parent ? { parent } : {}),
      ...(color ? { color } : {}),
      ...(["false", "0"].includes(value) ? { codable: false as const } : {}),
    })
    for (const part of parts) {
      compatible(part.localName === "Code")
      visit(part, depth + 1, guid)
    }
  }
  for (const child of children(container, ["Code"])) visit(child, 0)
  compatible(codes.length > 0)
  return codes
}

export function sameCategory(a: Category, b: Category) {
  return a.guid.toLowerCase() === b.guid.toLowerCase() && a.name.normalize("NFC") === b.name.normalize("NFC") &&
    a.description === b.description && a.color?.toUpperCase() === b.color?.toUpperCase() &&
    a.parent?.toLowerCase() === b.parent?.toLowerCase() && a.codable === b.codable
}

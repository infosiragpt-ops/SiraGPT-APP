import { requireValue, checkText } from "./model"
import { escapeMarkup } from "./table-transfer"
import { registerCodeGuid } from "./codebook-guid"

const aliases: Record<string, string> = {
  codigo: "name", code: "name", nombre: "name", name: "name",
  descripcion: "description", description: "description",
  padre: "parent", parent: "parent", color: "color", guid: "guid",
  codificable: "codable", iscodable: "codable",
}

type Code = { name: string; description: string; color: string; parent: string; codable: boolean; guid: string }
export type CodeEntry = Code & { depth: number }

function key(value: string) {
  return value.normalize("NFC").toUpperCase()
}

/** A new REFI codebook, with optional stable GUIDs. Resolve the whole
 * hierarchy first. Row order is significant only among siblings. */
export function codeTree([header, ...data]: string[][]) {
  requireValue(header && data.length && data.length <= 2000, "transferColumns")
  const fields = header.map(raw => {
    const name = raw.trim().normalize("NFD").replace(/\p{M}|\s/gu, "").toLowerCase()
    requireValue(Object.hasOwn(aliases, name), "transferColumns")
    return aliases[name]
  })
  requireValue(fields.includes("name") && new Set(fields).size === header.length, "transferColumns")
  const nodes = new Set<string>()
  const ids = new Set<string>()
  const children = new Map<string, Code[]>()
  for (const row of data) {
    requireValue(row.length === header.length, "invalidTable")
    const field = (name: string) => row[fields.indexOf(name)] ?? ""
    const name = field("name"), parent = field("parent"), color = field("color"), guid = field("guid")
    const description = field("description"), codable = field("codable").toLowerCase()
    checkText(name, 255)
    checkText(description, 4000)
    requireValue(name && !nodes.has(key(name)) && name === name.trim() && !/[\r\n\t]/.test(name), "transferHierarchy")
    requireValue((!color || /^#[A-Fa-f0-9]{6}$/.test(color)) &&
      ["", "true", "false", "1", "0"].includes(codable), "transferColumns")
    nodes.add(key(name))
    if (guid) registerCodeGuid(ids, guid)
    const list = children.get(key(parent)) ?? []
    list.push({ name, parent, color, guid, description, codable: !["false", "0"].includes(codable) })
    children.set(key(parent), list)
  }
  const result: CodeEntry[] = []
  function visit(parent: string, depth: number) {
    for (const child of children.get(key(parent)) ?? []) {
      requireValue(depth < 24, "transferHierarchy")
      result.push({ ...child, depth })
      visit(child.name, depth + 1)
    }
  }
  visit("", 0)
  // Unique names give every node a single parent. Any branch not reached
  // from the root has either an unresolved reference or a cycle.
  requireValue(result.length === nodes.size, "transferHierarchy")
  return result
}

export function codebook(codes: CodeEntry[], newId = () => crypto.randomUUID() as string) {
  const lines = ['<?xml version="1.0" encoding="UTF-8"?>', '<CodeBook xmlns="urn:QDA-XML:codebook:1.0">', '  <Codes>']
  const ids = new Set<string>()
  let depth = 0
  function close(to: number) {
    while (depth > to) lines.push("  ".repeat(2 + --depth) + "</Code>")
  }
  for (const code of codes) {
    close(code.depth)
    const id = code.guid || newId()
    registerCodeGuid(ids, id)
    const indent = "  ".repeat(2 + depth)
    const tint = code.color ? ' color="' + code.color + '"' : ""
    lines.push(indent + '<Code guid="' + id + '" name="' + escapeMarkup(code.name) + '" isCodable="' + code.codable + '"' + tint + '>')
    if (code.description) lines.push(indent + "  <Description>" + escapeMarkup(code.description) + "</Description>")
    depth++
  }
  close(0)
  lines.push("  </Codes>", "</CodeBook>", "")
  const xml = lines.join("\n")
  checkText(xml)
  return xml
}

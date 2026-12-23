import { DocumentProblem, MAX_BLOCKS, requireValue } from "./model"
import { checkSheetNames, MAX_SHEETS, singleDraft } from "./workbook-draft"
import { all, first, orderedParts, REL, RID, XL, type PackageData } from "./xml-package"
import type { PivotBinding } from "./workbook-pivot"

const TYPES = "http://schemas.openxmlformats.org/package/2006/content-types"
const CT = "[Content_Types].xml"
export const BOOK = "xl/workbook.xml"
const RELS = "xl/_rels/workbook.xml.rels"
const typePrefix = "application/vnd.openxmlformats-officedocument."

export function add(parent: Element, name: string, attrs: Record<string, string> = {}) {
  const node = parent.ownerDocument.createElementNS(parent.namespaceURI, (parent.prefix ? parent.prefix + ":" : "") + name)
  for (const [attr, value] of Object.entries(attrs)) node.setAttribute(attr, value)
  parent.appendChild(node)
  return node
}

/** Update the optional extended properties only for the conventional single
 * Worksheets heading. Preserve custom vectors and other producer metadata. */
async function extendSheetTitles(pkg: PackageData, names: string[], sheet: string) {
  const path = "docProps/app.xml"
  if (!pkg.zip.file(path)) return
  const props = await pkg.xml(path)
  const headings = first(props, "*", "HeadingPairs")?.firstElementChild
  const vector = first(props, "*", "TitlesOfParts")?.firstElementChild
  if (!headings || headings.children.length !== 2 || !vector || vector.children.length !== names.length) return
  const count = first(headings, "*", "i4")
  const labels = Array.from(vector.children)
  if (!count || count.textContent !== String(names.length) || first(headings, "*", "lpstr")?.textContent !== "Worksheets" ||
    labels.some((label, i) => label.localName !== "lpstr" || label.textContent !== names[i])) return
  add(vector, "lpstr", {}).textContent = sheet
  count.textContent = String(names.length + 1)
  vector.setAttribute("size", count.textContent)
  pkg.changed.add(path)
}

function available(make: (n: number) => string, used: Set<string>) {
  for (let i = 1; i <= 10000; i++) {
    const path = make(i)
    if (!used.has(path.toLowerCase())) return path
  }
  requireValue(false, "limit")
}

function nextPart(folder: string, base: string, used: Set<string>) {
  for (let n = 1; n <= 10000; n++) {
    const file = base + n + ".xml"
    const path = "xl/" + folder + "/" + file
    const rels = "xl/" + folder + "/_rels/" + file + ".rels"
    if (!used.has(path) && !used.has(rels)) return { file, path, rels }
  }
  requireValue(false, "limit")
}

async function inventory(pkg: PackageData) {
  const book = await pkg.xml(BOOK), rels = await pkg.xml(RELS), types = await pkg.xml(CT)
  const source = await orderedParts(pkg, BOOK)
  const list = first(book, XL, "sheets")
  requireValue(list && list.parentElement === book.documentElement && list.children.length === source.length &&
    source.every(entry => entry.element.parentElement === list) &&
    types.documentElement.namespaceURI === TYPES && rels.documentElement.namespaceURI === REL, "unsupported")
  const names = source.map(({ element }) => element.getAttribute("name") || "")
  const sheetNames = new Set(names.map(n => n.normalize("NFC").toLowerCase()))
  const targets = all(rels, REL, "Relationship")
  const ids = new Set(targets.map(node => node.getAttribute("Id")?.toLowerCase() || ""))
  const sheetIds = source.map(({ element }) => Number(element.getAttribute("sheetId")))
  requireValue(source.length > 0 && source.length < 1000 && names.length === sheetNames.size &&
    sheetIds.every(n => Number.isInteger(n) && n > 0 && n < 65535) &&
    new Set(sheetIds).size === source.length && ids.size === targets.length && !ids.has(""), "unsupported")
  return { book, rels, types, source, list, names, sheetNames, targets, ids, sheetIds }
}

function checkAppend(pkg: PackageData, tabs: Awaited<ReturnType<typeof inventory>>, pivot?: PivotBinding) {
  const { book, source, names, targets, types } = tabs
  requireValue(source.length < MAX_SHEETS && pkg.targets.length < MAX_BLOCKS, "limit")
  requireValue(pkg.targets.length && !pkg.zip.file("xl/calcChain.xml") &&
    !targets.some(node => node.getAttribute("Type") === RID + "/calcChain") &&
    (pivot?.book === book || (!first(book, XL, "pivotCaches") && !pkg.names.some(name => /^xl\/(?:pivot|slicer|timeline)/i.test(name)))) &&
    !["fileSharing", "externalReferences", "customWorkbookViews"].some(key => first(book, XL, key)), "protected")
  const parts = all(types, TYPES, "Override")
  const main = parts.filter(node => node.getAttribute("PartName") === "/" + BOOK)
  const calc = all(book, XL, "calcPr")
  requireValue(book.documentElement.localName === "workbook" && book.documentElement.namespaceURI === XL &&
    main.length === 1 && main[0].getAttribute("ContentType") === typePrefix + "spreadsheetml.sheet.main+xml" &&
    calc.length <= 1 && (!calc[0] || calc[0].parentElement === book.documentElement) &&
    targets.filter(node => node.getAttribute("Type") === RID + "/worksheet").length === source.length &&
    source.every(({ element, path }) => {
      const matches = parts.filter(node => node.getAttribute("PartName") === "/" + path)
      return ["visible", "hidden", "veryHidden"].includes(element.getAttribute("state") ?? "visible") &&
        matches.length === 1 && matches[0].getAttribute("ContentType") === typePrefix + "spreadsheetml.worksheet+xml"
    }), "unsupported")
  checkSheetNames(names.map(name => singleDraft("", name)))
}

/** Called after loadWorkbook has enforced workbook protection and package limits.
 * Never expose hidden tab names just to enable the action in the editor. */
export async function canAppendWorksheet(pkg: PackageData, pivot?: PivotBinding) {
  try {
    checkAppend(pkg, await inventory(pkg), pivot)
    return true
  } catch (error) {
    if (error instanceof DocumentProblem) return false
    throw error
  }
}

/** Reserve a native worksheet without changing existing IDs, order, paths
 * or the active tab. Only chart tabs get an automatically chosen name. */
export async function registerWorksheet(pkg: PackageData, requested?: string, pivot?: PivotBinding) {
  const tabs = await inventory(pkg)
  const { names, sheetNames, types, list, rels, ids, sheetIds, source } = tabs
  if (requested !== undefined) {
    checkAppend(pkg, tabs, pivot)
    checkSheetNames([...names, requested].map(name => singleDraft("", name)))
  }
  const used = new Set(pkg.names.map(n => n.toLowerCase()))
  for (const entry of all(types, TYPES, "Override")) used.add((entry.getAttribute("PartName") || "").slice(1).toLowerCase())
  const reserve = (folder: string, base: string, type: string) => {
    const file = nextPart(folder, base, used)
    used.add(file.path)
    add(types.documentElement, "Override", { PartName: "/" + file.path, ContentType: typePrefix + type + "+xml" })
    return file
  }
  const ws = reserve("worksheets", "sheet", "spreadsheetml.worksheet")
  const name = requested ?? available(n => n === 1 ? "Gráfico" : "Gráfico " + n, sheetNames)
  const id = available(n => "rIdSiraSheet" + n, ids)
  const sheet = add(list, "sheet", { name, sheetId: String(Math.max(...sheetIds) + 1) })
  sheet.setAttributeNS(RID, "r:id", id)
  add(rels.documentElement, "Relationship", { Id: id, Type: RID + "/worksheet", Target: ws.path.slice(3) })
  for (const path of [BOOK, RELS, CT]) pkg.changed.add(path)
  await extendSheetTitles(pkg, names, name)
  return { name, ws, reserve, count: source.length + 1 }
}

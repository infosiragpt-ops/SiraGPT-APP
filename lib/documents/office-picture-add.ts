import { canonical, relFile, mime, type graph as catalog } from "../../backend/src/services/document-editing/office-picture-parts"
import { all, REL, RID, type PackageData } from "./xml-package"
import { requireValue } from "./model"
import type { decodePicture } from "./office-picture"

type Catalog = ReturnType<typeof catalog>
const contentTypes = "[Content_Types].xml"

/** Allocate both a fresh media part and a fresh relationship. Never
 * retarget a shared image, an unused link or a missing referenced part. */
export function embed(pkg: PackageData, graph: Catalog, owner: XMLDocument, part: string, links: XMLDocument,
  photo: Awaited<ReturnType<typeof decodePicture>>) {
  const word = part === "word/document.xml"
  requireValue((word || /^ppt\/slides\/slide[1-9]\d*\.xml$/.test(part)) &&
    links.documentElement.namespaceURI === REL && links.documentElement.localName === "Relationships", "unsupported")
  const { extension, bytes } = photo
  requireValue(extension === "png" || extension === "jpeg", "unsupported")
  let n = 0, path: string
  do { path = (word ? "word/media/image" : "ppt/media/image") + ++n + "." + extension }
  while (graph.used.has(canonical(path)) || graph.used.has(canonical(relFile(path))))
  graph.used.add(canonical(path))
  const taken = new Set(all(links, REL, "Relationship").map(node => node.getAttribute("Id")))
  for (const node of all(owner, "*", "*")) for (const attr of Array.from(node.attributes)) {
    if (attr.namespaceURI === RID) taken.add(attr.value)
  }
  let id = 1
  while (taken.has("rId" + id)) id++
  const link = links.createElementNS(REL, "Relationship")
  link.setAttribute("Id", "rId" + id)
  link.setAttribute("Type", RID + "/image")
  link.setAttribute("Target", word ? path.slice(5) : path.replace(/^ppt\//, "../"))
  links.documentElement.appendChild(link)
  pkg.changed.add(relFile(part))
  if (graph.defaults.get(extension)?.getAttribute("ContentType") !== mime(extension)) {
    const types = graph.root as Element
    const override = !word || graph.defaults.has(extension)
    const entry = types.ownerDocument.createElementNS(types.namespaceURI, override ? "Override" : "Default")
    entry.setAttribute("ContentType", mime(extension))
    if (override) entry.setAttribute("PartName", "/" + path)
    else {
      entry.setAttribute("Extension", extension)
      graph.defaults.set(extension, entry)
    }
    types.insertBefore(entry, override ? null : types.firstChild)
    pkg.changed.add(contentTypes)
  }
  pkg.zip.file(path, bytes, { createFolders: false, compression: "STORE" })
  return { path, embed: "rId" + id }
}

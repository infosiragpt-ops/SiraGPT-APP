import { requireValue } from "./model"
import { all, attribute, first, openPackage, PPT, REL, RID, type PackageData } from "./xml-package"

const presentation = "ppt/presentation.xml"
const relations = "ppt/_rels/presentation.xml.rels"
const content = "[Content_Types].xml"
const TYPES = "http://schemas.openxmlformats.org/package/2006/content-types"
const MASTER = "ppt/notesMasters/notesMaster1.xml"
const MR = "ppt/notesMasters/_rels/notesMaster1.xml.rels"
const prefix = "application/vnd.openxmlformats-officedocument.presentationml."
const entries = (rel: XMLDocument) => all(rel, REL, "Relationship")

function relationship(doc: XMLDocument, type: string, target: string) {
  const used = new Set(entries(doc).map(link => link.getAttribute("Id")))
  requireValue(used.size === entries(doc).length && !used.has(null) && !used.has(""), "protected")
  let i = 1
  while (used.has("rId" + i)) i++
  const link = doc.createElementNS(REL, "Relationship")
  link.setAttribute("Id", "rId" + i)
  link.setAttribute("Type", RID + "/" + type)
  link.setAttribute("Target", target)
  doc.documentElement.appendChild(link)
  return "rId" + i
}

// Generate one local blank slide only when a user actually adds a note to a
// missing part. None of the source presentation is passed to the generator.
async function blankParts() {
  const { default: Presentation } = await import("pptxgenjs")
  const deck = new Presentation()
  deck.addSlide()
  const data = await deck.write({ outputType: "arraybuffer", compression: true })
  return openPackage(data as ArrayBuffer)
}

export async function newNotesWriter(pkg: PackageData) {
  const doc = await pkg.xml(presentation)
  const relationships = await pkg.xml(relations)
  const types = await pkg.xml(content)
  const masterLinks = entries(relationships).filter(el => el.getAttribute("Type") === RID + "/notesMaster")
  const refs = all(doc, PPT, "notesMasterId")
  const slideMaster = first(doc, PPT, "sldMasterIdLst")
  const existing = masterLinks[0]
  const used = new Set(pkg.names.map(name => name.toLowerCase()))
  for (const entry of all(types, TYPES, "Override")) used.add((entry.getAttribute("PartName") || "").slice(1).toLowerCase())
  if (!slideMaster || slideMaster.parentElement !== doc.documentElement || !first(doc, PPT, "notesSz") ||
    types.documentElement.namespaceURI !== TYPES || masterLinks.length > 1 || refs.length > 1) return
  if (existing) {
    if (!["notesMasters/notesMaster1.xml", "/" + MASTER].includes(existing.getAttribute("Target") || "") ||
      !pkg.zip.file(MASTER) || !existing.getAttribute("Id") ||
      (refs.length && attribute(refs[0], RID, "id") !== existing.getAttribute("Id"))) return
  } else if (first(doc, PPT, "notesMasterIdLst") || used.has(MASTER.toLowerCase()) || used.has(MR.toLowerCase()) ||
    !pkg.zip.file("ppt/theme/theme1.xml") || pkg.names.some(n => /^ppt\/notes(?:Masters|Slides)\//i.test(n))) return
  const add = (path: string, xml: string, type?: "notesSlide" | "notesMaster") => {
    requireValue(!used.has(path.toLowerCase()), "protected")
    used.add(path.toLowerCase())
    pkg.zip.file(path, xml, { createFolders: false, compression: "DEFLATE" })
    if (type) {
      const node = types.createElementNS(TYPES, "Override")
      node.setAttribute("PartName", "/" + path)
      node.setAttribute("ContentType", prefix + type + "+xml")
      types.documentElement.appendChild(node)
      pkg.changed.add(content)
    }
  }
  let blank: PackageData | undefined
  let next = 1
  return async (slide: string, rels: string, populate: (xml: XMLDocument) => void) => {
    if (!blank) {
      blank = await blankParts()
      if (!existing) {
        add(MASTER, await blank.readString(MASTER), "notesMaster")
        add(MR, await blank.readString(MR))
        const id = relationship(relationships, "notesMaster", MASTER.slice(4))
        const list = doc.createElementNS(PPT, "p:notesMasterIdLst")
        const ref = doc.createElementNS(PPT, "p:notesMasterId")
        ref.setAttributeNS(RID, "r:id", id)
        list.appendChild(ref)
        doc.documentElement.insertBefore(list, slideMaster.nextSibling)
        pkg.changed.add(presentation)
        pkg.changed.add(relations)
      }
    }
    let name, file, reverse
    do {
      name = "notesSlide" + next++ + ".xml"
      file = "ppt/notesSlides/" + name
      reverse = "ppt/notesSlides/_rels/" + name + ".rels"
    } while (used.has(file.toLowerCase()) || used.has(reverse.toLowerCase()))
    const note = (await blank.xml("ppt/notesSlides/notesSlide1.xml")).cloneNode(true) as XMLDocument
    populate(note)
    const back = types.implementation.createDocument(REL, "Relationships", null)
    relationship(back, "notesMaster", "../" + MASTER.slice(4))
    relationship(back, "slide", "../" + slide.slice(4))
    add(file, new XMLSerializer().serializeToString(note), "notesSlide")
    add(reverse, new XMLSerializer().serializeToString(back))
    relationship(await pkg.xml(rels), "notesSlide", "../notesSlides/" + name)
    pkg.changed.add(rels)
  }
}

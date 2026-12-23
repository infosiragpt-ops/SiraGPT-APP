import { requireValue } from "./model"

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

export function registerCodeGuid(ids: Set<string>, guid: string) {
  const key = guid.toLowerCase()
  requireValue(uuid.test(guid) && !ids.has(key), "transferColumns")
  ids.add(key)
}

/** Apply the same identity rules to the complete hierarchy when saving XML.
 * Leave absent legacy IDs and extension elements as supplied by the author. */
export function checkCodeGuids(root: Element) {
  if (root.namespaceURI && root.namespaceURI !== "urn:QDA-XML:codebook:1.0") return
  const ids = new Set<string>()
  for (const code of root.getElementsByTagNameNS(root.namespaceURI, "Code")) {
    const guid = code.getAttribute("guid")
    if (guid !== null) registerCodeGuid(ids, guid)
  }
}

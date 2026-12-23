import { publicLink } from "./browser-reader"

type ResearchLinks = { url?: string | null; htmlUrl?: string | null; pdfUrl?: string | null; doi?: string | null }

/** Only offer public destinations. A DOI may be an identifier or a full
 * resolver link. Never turn an arbitrary string into a resolver query. */
export function researchLink(source: ResearchLinks) {
  const doi = String(source.doi || "").trim().replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, "")
  const resolver = /^10\.\d{4,9}\/[^\s?#\\]+$/i.test(doi) ? "https://doi.org/" + doi : ""
  return publicLink(source.url || "") || publicLink(source.htmlUrl || "") ||
    publicLink(resolver) || publicLink(source.pdfUrl || "")
}

/** Materialize only public references for the sources drawer and local
 * export. Keep abstracts, raw provider payloads and private metadata out. */
export function researchReferences(raw: unknown) {
  const seen = new Set<string>()
  const links: Array<{ title: string; url: string; domain: string }> = []
  for (const item of Array.isArray(raw) ? raw.slice(0, 100) : []) {
    if (!item || typeof item !== "object") continue
    const url = researchLink(item)
    if (!url || seen.has(url)) continue
    const domain = new URL(url).hostname
    const title = typeof item.title === "string" ? item.title.replace(/\s+/g, " ").trim().slice(0, 256) : ""
    seen.add(url)
    links.push({ title: title || domain, domain, url })
  }
  return links
}

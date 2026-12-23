import type { ResearchResultSource } from "./research-results"

export type CitationExportStyle = "apa" | "ieee" | "vancouver" | "bibtex" | "ris"

const PROVIDER_LABELS: Record<string, string> = {
  openalex: "OpenAlex",
  crossref: "Crossref",
  semantic: "Semantic Scholar",
  semanticscholar: "Semantic Scholar",
  pubmed: "PubMed",
  europepmc: "Europe PMC",
  scielo: "SciELO",
  redalyc: "Redalyc",
  doaj: "DOAJ",
  arxiv: "arXiv",
  dblp: "DBLP",
  datacite: "DataCite",
  biorxiv: "bioRxiv",
  medrxiv: "medRxiv",
  core: "CORE",
  wos: "Web of Science",
  scopus: "Scopus",
}

const STUDY_TYPE_LABELS: Record<string, string> = {
  meta_analysis: "Meta-análisis",
  systematic_review: "Revisión sistemática",
  review: "Revisión de literatura",
  rct: "Ensayo clínico (ECA)",
  cohort: "Estudio de cohorte",
  case_control: "Casos y controles",
  case_study: "Estudio de caso",
  cross_sectional: "Estudio transversal",
  qualitative: "Estudio cualitativo",
  quantitative: "Estudio cuantitativo",
  mixed_methods: "Métodos mixtos",
  observational: "Observacional",
  experimental: "Experimental",
}

export function providerDisplayName(provider?: string | null): string {
  const key = String(provider || "").trim().toLowerCase()
  return PROVIDER_LABELS[key] || (provider ? String(provider) : "Índice")
}

export function studyTypeLabel(studyType?: string | null): string | null {
  const key = String(studyType || "").trim().toLowerCase()
  if (!key || key === "unknown") return null
  return STUDY_TYPE_LABELS[key] || key.replace(/_/g, " ")
}

type ParsedAuthor = { family: string; given: string[] }

function rawAuthors(source: ResearchResultSource): string[] {
  if (!Array.isArray(source.authors)) return []
  return source.authors
    .map((author) => (typeof author === "string" ? author : author?.name || ""))
    .map((name) => name.replace(/\s+/g, " ").trim())
    .filter(Boolean)
}

function parseAuthor(name: string): ParsedAuthor {
  const clean = name.replace(/\s+/g, " ").trim()
  if (clean.includes(",")) {
    const [family, rest = ""] = clean.split(",")
    return {
      family: family.trim(),
      given: rest.trim().split(/\s+/).filter(Boolean),
    }
  }
  const parts = clean.split(/\s+/).filter(Boolean)
  if (parts.length <= 1) return { family: parts[0] || clean, given: [] }
  return { family: parts[parts.length - 1], given: parts.slice(0, -1) }
}

function initials(parts: string[], withDots = true): string {
  return parts
    .map((p) => p.replace(/[^A-Za-zÀ-ÖØ-öø-ÿ]/g, ""))
    .filter(Boolean)
    .map((p) => (withDots ? `${p[0].toUpperCase()}.` : p[0].toUpperCase()))
    .join(withDots ? " " : "")
}

function cleanDoi(doi?: string | null): string {
  return String(doi || "").trim().replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, "")
}

function ensurePeriod(value: string): string {
  const s = value.trim()
  if (!s) return ""
  return /[.!?]$/.test(s) ? s : `${s}.`
}

export function formatCitationApa(source: ResearchResultSource): string {
  const parsed = rawAuthors(source).map(parseAuthor)
  const formattedAuthors = parsed.map((a) => {
    const ini = initials(a.given, true)
    return ini ? `${a.family}, ${ini}` : a.family
  })
  let authorBlock = ""
  if (formattedAuthors.length === 1) authorBlock = formattedAuthors[0]
  else if (formattedAuthors.length <= 20 && formattedAuthors.length > 1) {
    authorBlock = `${formattedAuthors.slice(0, -1).join(", ")}, & ${formattedAuthors[formattedAuthors.length - 1]}`
  } else if (formattedAuthors.length > 20) {
    authorBlock = `${formattedAuthors.slice(0, 19).join(", ")}, ... ${formattedAuthors[formattedAuthors.length - 1]}`
  }

  const year = source.year ? `(${source.year}).` : "(s. f.)."
  const title = ensurePeriod(String(source.title || "Sin título"))
  const journal = String(source.journal || source.venue || "").trim()
  const venue = journal ? ensurePeriod(journal) : ""
  const doi = cleanDoi(source.doi)
  const link = doi ? `https://doi.org/${doi}` : String(source.url || source.htmlUrl || source.pdfUrl || "").trim()
  return [authorBlock, year, title, venue, link].filter(Boolean).join(" ").replace(/\s+/g, " ").trim()
}

export function formatCitationIeee(source: ResearchResultSource, index?: number): string {
  const prefix = typeof index === "number" ? `[${index + 1}] ` : ""
  const parsed = rawAuthors(source).map(parseAuthor)
  const formatted = parsed.map((a) => {
    const ini = initials(a.given, true)
    return ini ? `${ini} ${a.family}` : a.family
  })
  let authorBlock = ""
  if (formatted.length === 1) authorBlock = formatted[0]
  else if (formatted.length === 2) authorBlock = `${formatted[0]} and ${formatted[1]}`
  else if (formatted.length > 2 && formatted.length <= 6) {
    authorBlock = `${formatted.slice(0, -1).join(", ")}, and ${formatted[formatted.length - 1]}`
  } else if (formatted.length > 6) {
    authorBlock = `${formatted[0]} et al.`
  }
  const title = source.title ? `"${String(source.title).trim()},"` : ""
  const journal = String(source.journal || source.venue || "").trim()
  const venue = journal ? `${journal},` : ""
  const year = source.year ? `${source.year}.` : ""
  const doi = cleanDoi(source.doi)
  const doiPart = doi ? `doi: ${doi}.` : ""
  return `${prefix}${[authorBlock ? `${authorBlock},` : "", title, venue, year, doiPart].filter(Boolean).join(" ")}`
    .replace(/\s+/g, " ")
    .trim()
}

export function formatCitationVancouver(source: ResearchResultSource, index?: number): string {
  const prefix = typeof index === "number" ? `${index + 1}. ` : ""
  const parsed = rawAuthors(source).map(parseAuthor)
  const formatted = parsed.slice(0, 6).map((a) => {
    const ini = initials(a.given, false)
    return ini ? `${a.family} ${ini}` : a.family
  })
  const authorBlock = formatted.length
    ? `${formatted.join(", ")}${parsed.length > 6 ? ", et al" : ""}.`
    : ""
  const title = ensurePeriod(String(source.title || "Sin título"))
  const journal = String(source.journal || source.venue || "").trim()
  const year = source.year ? `${source.year}` : ""
  const pub = [journal, year].filter(Boolean).join(". ")
  const doi = cleanDoi(source.doi)
  const doiPart = doi ? `doi:${doi}` : ""
  return `${prefix}${[authorBlock, title, pub ? `${pub}.` : "", doiPart].filter(Boolean).join(" ")}`
    .replace(/\s+/g, " ")
    .trim()
}

function bibtexEscape(value: string): string {
  return value.replace(/[{}]/g, "").replace(/\s+/g, " ").trim()
}

function bibtexKey(source: ResearchResultSource, index: number): string {
  const first = rawAuthors(source)[0]
  const family = first ? parseAuthor(first).family : "ref"
  const slug = family
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9]/g, "")
    .toLowerCase() || "ref"
  const year = source.year || "nd"
  const titleWord = String(source.title || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .find((w) => w.length >= 4) || `s${index + 1}`
  return `${slug}${year}${titleWord}`
}

export function formatBibtexEntry(source: ResearchResultSource, index = 0): string {
  const key = bibtexKey(source, index)
  const authors = rawAuthors(source)
  const journal = String(source.journal || source.venue || "").trim()
  const doi = cleanDoi(source.doi)
  const url = doi ? `https://doi.org/${doi}` : String(source.url || source.htmlUrl || source.pdfUrl || "").trim()
  const fields: Array<[string, string]> = []
  if (source.title) fields.push(["title", bibtexEscape(String(source.title))])
  if (authors.length) fields.push(["author", bibtexEscape(authors.join(" and "))])
  if (journal) fields.push(["journal", bibtexEscape(journal)])
  if (source.year) fields.push(["year", String(source.year)])
  if (doi) fields.push(["doi", doi])
  if (url) fields.push(["url", url])
  const body = fields.map(([k, v]) => `  ${k} = {${v}}`).join(",\n")
  return `@article{${key},\n${body}\n}`
}

export function formatRisEntry(source: ResearchResultSource): string {
  const lines: string[] = ["TY  - JOUR"]
  if (source.title) lines.push(`TI  - ${String(source.title).replace(/\s+/g, " ").trim()}`)
  for (const author of rawAuthors(source)) {
    lines.push(`AU  - ${author}`)
  }
  const journal = String(source.journal || source.venue || "").trim()
  if (journal) lines.push(`JO  - ${journal}`)
  if (source.year) lines.push(`PY  - ${source.year}`)
  const doi = cleanDoi(source.doi)
  if (doi) lines.push(`DO  - ${doi}`)
  const url = doi ? `https://doi.org/${doi}` : String(source.url || source.htmlUrl || source.pdfUrl || "").trim()
  if (url) lines.push(`UR  - ${url}`)
  if (source.abstract) lines.push(`AB  - ${String(source.abstract).replace(/\s+/g, " ").trim()}`)
  lines.push("ER  -")
  return lines.join("\n")
}

export function formatCitationBatch(sources: ResearchResultSource[], style: CitationExportStyle): string {
  const items = Array.isArray(sources) ? sources : []
  if (!items.length) return ""
  switch (style) {
    case "apa":
      return items.map((s) => formatCitationApa(s)).join("\n\n")
    case "ieee":
      return items.map((s, i) => formatCitationIeee(s, i)).join("\n")
    case "vancouver":
      return items.map((s, i) => formatCitationVancouver(s, i)).join("\n")
    case "bibtex":
      return items.map((s, i) => formatBibtexEntry(s, i)).join("\n\n")
    case "ris":
      return items.map((s) => formatRisEntry(s)).join("\n\n")
  }
}

export function downloadCitationFile(sources: ResearchResultSource[], style: "bibtex" | "ris", basename = "referencias-siragpt") {
  if (typeof window === "undefined" || typeof document === "undefined" || !sources.length) return false
  const content = formatCitationBatch(sources, style)
  if (!content) return false
  const ext = style === "bibtex" ? "bib" : "ris"
  const mime = style === "bibtex" ? "application/x-bibtex;charset=utf-8" : "application/x-research-info-systems;charset=utf-8"
  const blob = new Blob([content], { type: mime })
  const url = URL.createObjectURL(blob)
  try {
    const a = document.createElement("a")
    a.href = url
    a.download = `${basename}.${ext}`
    document.body.appendChild(a)
    a.click()
    a.remove()
    return true
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
}

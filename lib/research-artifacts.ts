import { researchLink } from "./chat/research-links"
import { researchKeyFinding, type ResearchResultSource } from "@/lib/research-results"

export const RESEARCH_ARTIFACT_EVENT = "siragpt:research-artifact"

export type ResearchArtifactFormat = "docx" | "pptx"

export type ResearchArtifactRequest = {
  query: string
  title: string
  format: ResearchArtifactFormat
  slideCount?: number
  outline: string[]
  sources: ResearchResultSource[]
}

export const DEFAULT_RESEARCH_DOCX_OUTLINE = [
  "Resumen ejecutivo",
  "Pregunta y alcance",
  "Método de búsqueda",
  "Síntesis de la evidencia",
  "Limitaciones",
  "Conclusiones y recomendaciones",
]

export const DEFAULT_RESEARCH_PPTX_OUTLINE = [
  "Pregunta y contexto",
  "Cómo se obtuvo la evidencia",
  "Hallazgos principales",
  "Implicancias prácticas",
  "Conclusiones y próximos pasos",
]

export function researchArtifactContentSlides(totalSlides: number, hasSources = true) {
  const total = Math.max(2, Math.min(40, Math.round(Number(totalSlides) || 8)))
  const shell = 1 + (total >= 5 ? 1 : 0) + (hasSources && total >= 7 ? 1 : 0)
  return Math.max(1, total - shell)
}

export function fitResearchOutline(outline: string[], target: number) {
  const count = Number.isFinite(target) ? Math.max(0, Math.min(40, Math.floor(target))) : 0
  const next: string[] = []
  const seen = new Set<string>()
  const add = (value: string) => {
    const item = String(value || "").replace(/\s+/g, " ").trim()
    const name = item.toLocaleLowerCase("es")
    if (next.length < count && item.length >= 3 && !seen.has(name)) {
      seen.add(name)
      next.push(item)
    }
  }
  for (const item of Array.isArray(outline) ? outline : []) add(item)
  for (const item of DEFAULT_RESEARCH_PPTX_OUTLINE) add(item)
  // Advance the counter on *every* attempt. A hand-written "Sección 7"
  // must not stall the UI when it collides with a suggested heading.
  for (let index = next.length + 1; next.length < count; index++) add("Sección " + index)
  return next
}

export function researchArtifactIssue(request: ResearchArtifactRequest): string | undefined {
  if (!request || !["docx", "pptx"].includes(request.format)) return "Selecciona Word o PowerPoint."
  if (!request.title?.trim() || request.title.trim().length > 160) return "El título admite de 1 a 160 caracteres."
  if (typeof request.query !== "string" || request.query.trim().length > 1200) return "Acorta la consulta a 1200 caracteres."
  if (!request.sources?.length || request.sources.length > 12) return "Selecciona entre 1 y 12 estudios."
  if (request.sources.some(item => !item?.title?.trim())) return "Selecciona estudios que tengan título."
  if (!request.outline?.length || request.outline.length > 40) return "El esquema admite de 1 a 40 secciones."
  const names = request.outline.map(item => item.replace(/\s+/g, " ").trim().toLocaleLowerCase("es"))
  if (names.some(item => item.length < 3 || item.length > 120)) return "Cada sección debe tener entre 3 y 120 caracteres."
  if (new Set(names).size !== names.length) return "Hay secciones repetidas. Asigna un título distinto a cada una."
  if (request.format === "pptx") {
    const count = request.slideCount ?? 0
    if (!Number.isInteger(count) || count < 2 || count > 40) return "Elige un número entero de 2 a 40 diapositivas."
    if (request.outline.length !== researchArtifactContentSlides(count)) return "Revisa el número de secciones de contenido."
  }
}

export function researchArtifactLabel(request: ResearchArtifactRequest) {
  return (request.format === "pptx" ? "Crear PowerPoint científico" : "Crear Word científico") + " · " + request.title.trim()
}

// Only fields the research renderer consumes. Provider payloads, drafts,
// previous attachments and private URLs must not travel with this turn.
function exportStudy(item: ResearchResultSource) {
  const compact = (value: unknown, max: number) => {
    const s = String(value ?? "").replace(/\s+/g, " ").trim()
    return s.length > max ? s.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, "") + "…" : s
  }
  const doi = String(item.doi || "").trim().replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, "")
  const sample = item.sampleSize || item.sampleSizes?.[0] || item.effects?.sampleSizes?.[0] || item.evidence?.sampleSizes?.[0]
  return {
    title: compact(item.title, 320), year: item.year,
    authors: (Array.isArray(item.authors) ? item.authors : []).slice(0, 20)
      .map(author => compact(typeof author === "string" ? author : author?.name, 120)).filter(Boolean),
    doi: doi.length <= 220 && /^10\.\d{4,9}\/[-a-z0-9._;()/:]+$/i.test(doi) ? doi : undefined,
    url: researchLink(item), journal: compact(item.journal || item.venue, 220),
    studyType: compact(item.studyType, 100), sampleSize: compact(sample, 120),
    integrityStatus: compact(item.integrityStatus, 80), peerReviewStatus: compact(item.peerReviewStatus, 80),
    keyFinding: compact(researchKeyFinding(item), 900),
    citations: item.citations ?? item.citationCount,
  }
}

export function buildResearchExport(request: ResearchArtifactRequest) {
  const issue = researchArtifactIssue(request)
  if (issue) throw new Error(issue)
  const { format, title, query, outline, slideCount } = request
  const displayPrompt = researchArtifactLabel(request)
  // The complete outline, title and query are separate typed fields. Don't
  // concatenate a second copy that can overflow the 6k prompt limit.
  return {
    prompt: displayPrompt, displayPrompt, format, template: "academic", complexity: "high" as const,
    outline: outline.map(item => item.trim()), researchSources: request.sources.map(exportStudy),
    researchExport: { title: title.trim(), query: query.trim(), ...(format === "pptx" ? { slideCount } : {}) },
  }
}

export function buildResearchArtifactPrompt(request: ResearchArtifactRequest) {
  const title = request.title.trim() || `Síntesis científica: ${request.query}`
  const outline = request.outline.map((item, index) => `${index + 1}. ${item}`).join("\n")
  if (request.format === "pptx") {
    return [
      `Crea una presentación PowerPoint editable titulada "${title}" con exactamente ${request.slideCount || 8} diapositivas en total.`,
      `Consulta científica original: ${request.query}`,
      "Respeta este esquema aprobado y su orden:",
      outline,
      "Sintetiza la evidencia seleccionada sin inventar resultados. Incluye citas [S#] visibles y procedencia en gráficos y cifras.",
    ].join("\n")
  }
  return [
    `Crea un documento Word editable titulado "${title}".`,
    `Consulta científica original: ${request.query}`,
    "Respeta este esquema aprobado y su orden:",
    outline,
    "Incluye una matriz de evidencia editable, citas [S#], DOI y limitaciones de la evidencia.",
  ].join("\n")
}

export function dispatchResearchArtifact(request: ResearchArtifactRequest) {
  if (typeof document === "undefined") return
  document.dispatchEvent(new CustomEvent<ResearchArtifactRequest>(RESEARCH_ARTIFACT_EVENT, { detail: request }))
}

// @vitest-environment node
import { describe, expect, it } from "vitest"
import {
  formatBibtexEntry,
  formatCitationApa,
  formatCitationBatch,
  formatCitationIeee,
  formatCitationVancouver,
  formatRisEntry,
  providerDisplayName,
  studyTypeLabel,
} from "@/lib/research-citations"
import { buildResearchAnalysisPrompt } from "@/lib/research-results"
import { advanceSearch, newAcademicSearch } from "@/lib/chat/academic-search"

const sampleSources = [
  {
    source: "openalex",
    title: "Administrative management and public service quality",
    authors: ["María López", "Carlos Pérez"],
    year: 2024,
    journal: "Public Management Review",
    doi: "10.1234/pmr.2024.01",
    abstract: "Results showed significant improvements in institutional efficiency.",
  },
  {
    source: "scielo",
    title: "Gestión administrativa en universidades latinoamericanas",
    authors: ["Ana Torres"],
    year: 2023,
    journal: "Revista de Administración",
    doi: "https://doi.org/10.5678/ra.2023.02",
  },
]

describe("research citations and labels", () => {
  it("formats APA 7, IEEE, Vancouver, BibTeX and RIS deterministically", () => {
    const apa = formatCitationApa(sampleSources[0])
    expect(apa).toContain("López, M., & Pérez, C.")
    expect(apa).toContain("(2024).")
    expect(apa).toContain("https://doi.org/10.1234/pmr.2024.01")

    const ieee = formatCitationIeee(sampleSources[0], 0)
    expect(ieee).toContain("[1] M. López and C. Pérez")
    expect(ieee).toContain("doi: 10.1234/pmr.2024.01.")

    const vancouver = formatCitationVancouver(sampleSources[0], 0)
    expect(vancouver).toContain("1. López M, Pérez C.")
    expect(vancouver).toContain("doi:10.1234/pmr.2024.01")

    const bib = formatBibtexEntry(sampleSources[0], 0)
    expect(bib).toContain("@article{lopez2024administrative,")
    expect(bib).toContain("doi = {10.1234/pmr.2024.01}")

    const ris = formatRisEntry(sampleSources[1])
    expect(ris).toContain("TY  - JOUR")
    expect(ris).toContain("DO  - 10.5678/ra.2023.02")
    expect(ris).toContain("ER  -")

    expect(formatCitationBatch(sampleSources, "apa").split("\n\n")).toHaveLength(2)
  })

  it("maps scholarly index ids and study types to clean Spanish labels", () => {
    expect(providerDisplayName("openalex")).toBe("OpenAlex")
    expect(providerDisplayName("scielo")).toBe("SciELO")
    expect(providerDisplayName("semantic")).toBe("Semantic Scholar")
    expect(studyTypeLabel("systematic_review")).toBe("Revisión sistemática")
    expect(studyTypeLabel("rct")).toBe("Ensayo clínico (ECA)")
    expect(studyTypeLabel("unknown")).toBeNull()
  })

  it("builds focused research analysis follow-up prompts", () => {
    const prompt = buildResearchAnalysisPrompt("gestión administrativa", sampleSources, "framework")
    expect(prompt).toContain("marco teórico")
    expect(prompt).toContain("DOI 10.1234/pmr.2024.01")
    expect(prompt).toContain("Tema de investigación: gestión administrativa")
  })
})

describe("adaptive academic search state telemetry", () => {
  it("uses an adaptive candidate target for small counts and tracks live pipeline state", () => {
    let state = newAcademicSearch("u1", "c1", "t1", "m1", "búscame 2 artículos científicos de gestión administrativa")
    expect(state.topK).toBe(2)
    expect(state.target).toBe(24)
    expect(state.stage).toBe("preparing")

    state = advanceSearch(state, {
      type: "start",
      query: state.query,
      target: 24,
      batchSize: 8,
      topK: 2,
      providers: ["openalex", "scielo"],
      queries: ["gestion administrativa", "administrative management"],
      discipline: {
        id: "business_economics",
        label: "Negocios y economia",
        confidence: "high",
        score: 7,
        matchedTerms: ["gestion", "administrativa"],
        controlledVocabulary: ["organizational management"],
        providerPriority: ["openalex", "scielo"],
        explicit: false,
      },
      startedAt: Date.now(),
    })
    expect(state.stage).toBe("collecting")
    expect(state.discipline?.id).toBe("business_economics")
    expect(state.providerProgress.openalex.state).toBe("active")

    state = advanceSearch(state, {
      type: "batch",
      batchN: 1,
      round: 1,
      provider: "openalex",
      requested: 8,
      received: 8,
      unique: 6,
      duplicates: 2,
      confirmations: 1,
      totalCollected: 6,
      target: 24,
      sources: [sampleSources[0]],
    })
    expect(state.corroboratedCount).toBe(1)
    expect(state.providerProgress.openalex.contributed).toBe(6)
    expect(state.recentDiscoveries).toHaveLength(1)

    state = advanceSearch(state, {
      type: "synthesis",
      overview: "Se analizaron 2 estudios recientes.",
      stats: {
        count: 2,
        yearRange: { from: 2023, to: 2024 },
        medianYear: 2024,
        byYear: { "2023": 1, "2024": 1 },
        openAccess: 2,
        openAccessRate: 100,
        withDoi: 2,
        totalCitations: 61,
        studyTypes: {},
      },
      themes: [{ keyword: "efficiency", label: "Efficiency", count: 2, paperIndexes: [0, 1] }],
      consensus: [],
      contradictions: [],
      gaps: [],
      keyFindings: [],
      qualityBreakdown: { high: 1, moderate: 1, low: 0 },
    })
    expect(state.stage).toBe("synthesizing")
    expect(state.synthesis?.overview).toBe("Se analizaron 2 estudios recientes.")
  })
})

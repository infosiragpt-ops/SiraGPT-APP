// @vitest-environment jsdom
import React from "react"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { ResearchProgress } from "@/components/chat/research-progress"
import SearchActivityPanel from "@/components/chat/search-activity-panel"
import type { SearchActivityState } from "@/lib/chat/academic-search"
import apiClient from "@/lib/api"

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}))

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const mockSources = [
  {
    source: "openalex",
    sources: ["openalex", "crossref"],
    sourceCount: 2,
    title: "Administrative management practices in public institutions",
    authors: ["María López", "Carlos Pérez"],
    year: 2024,
    journal: "Journal of Public Management",
    doi: "10.1234/jpm.2024.1",
    doiStatus: "format_valid" as const,
    doiResolutionStatus: "resolved" as const,
    openAccess: true,
    peerReviewStatus: "confirmed" as const,
    evidenceLevel: "high" as const,
    citationCount: 34,
    keyFinding: "Digital workflow redesign improved institutional efficiency by 28%.",
    abstract: "Empirical study on n=210 administrative units.",
  },
  {
    source: "scielo",
    sources: ["scielo"],
    sourceCount: 1,
    title: "Modernización de la gestión administrativa universitaria",
    authors: ["Ana Torres"],
    year: 2023,
    journal: "Revista Gestión",
    doi: "10.5678/rg.2023.2",
    doiStatus: "format_valid" as const,
    doiResolutionStatus: "resolved" as const,
    openAccess: true,
    peerReviewStatus: "likely_peer_reviewed" as const,
    evidenceLevel: "moderate" as const,
    citationCount: 14,
  },
]

function makeActivity(overrides: Partial<SearchActivityState> = {}): SearchActivityState {
  const now = Date.now()
  return {
    ownerId: "user-1",
    chatId: "chat-1",
    turn: "turn-1",
    messageId: "msg-ai-1",
    query: "búscame 2 artículos científicos de gestión administrativa",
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
    target: 24,
    batchSize: 8,
    topK: 2,
    providers: ["openalex", "scielo"],
    providerProgress: {
      openalex: { state: "done", contributed: 12, confirmations: 2, durationMs: 850 },
      scielo: { state: "active", contributed: 6, confirmations: 1, durationMs: 600 },
    },
    recentDiscoveries: [mockSources[0]],
    corroboratedCount: 3,
    doiSummary: { candidates: 2, resolved: 2, notFound: 0, unavailable: 0 },
    synthesis: {
      overview: "Se analizaron 2 estudios recientes de alto rigor sobre gestión administrativa.",
      stats: {
        count: 2,
        yearRange: { from: 2023, to: 2024 },
        medianYear: 2024,
        byYear: { "2023": 1, "2024": 1 },
        openAccess: 2,
        openAccessRate: 100,
        withDoi: 2,
        totalCitations: 48,
        studyTypes: {},
      },
      themes: [{ keyword: "efficiency", label: "Efficiency", count: 2, paperIndexes: [0, 1] }],
      consensus: ["Ambos estudios convergen en mejoras de eficiencia administrativa."],
      contradictions: [],
      gaps: ["Se requiere seguimiento longitudinal mayor a 24 meses."],
      keyFindings: [],
      qualityBreakdown: { high: 1, moderate: 1, low: 0 },
    },
    startedAt: now - 4000,
    updatedAt: now,
    elapsedMs: 4000,
    status: "running",
    stage: "collecting",
    label: "Recopilando fuentes",
    percent: 45,
    totalCollected: 18,
    selectedCount: undefined,
    selectedSources: undefined,
    report: "",
    count: 1,
    entries: [
      { id: "0", title: "openalex · lote 1", body: "12 fuentes nuevas", at: now, status: "complete", sources: [mockSources[0]] },
    ],
    ...overrides,
  }
}

describe("ResearchProgress live cockpit & SearchActivityPanel studio", () => {
  it("renders live pipeline stages, provider pills, and discovery stream while running", () => {
    const onOpen = vi.fn()
    const activity = makeActivity()
    render(<ResearchProgress badge={activity} onOpen={onOpen} />)

    const trigger = screen.getByRole("button", { name: /Recopilando fuentes/i })
    expect(trigger.getAttribute("data-search-activity-id")).toBe("msg-ai-1")
    expect(screen.getByText("Negocios y economia")).toBeTruthy()
    expect(screen.getByText("OpenAlex")).toBeTruthy()
    expect(screen.getByText("+12")).toBeTruthy()
    expect(screen.getByText("Hallazgos en vivo")).toBeTruthy()
    expect(screen.getByText(mockSources[0].title)).toBeTruthy()
    // Live discovery items in the chat card must not render duplicate links.
    expect(screen.queryByRole("link", { name: mockSources[0].title })).toBeNull()

    fireEvent.click(trigger)
    expect(onOpen).toHaveBeenCalledWith("msg-ai-1")
  })

  it("renders completed verification badges and quick export actions", () => {
    const onOpen = vi.fn()
    const activity = makeActivity({
      status: "complete",
      stage: "complete",
      label: "Investigación completada",
      percent: 100,
      selectedCount: 2,
      selectedSources: mockSources,
    })
    render(<ResearchProgress badge={activity} onOpen={onOpen} />)

    expect(screen.getByText(/2 DOI verificados/)).toBeTruthy()
    expect(screen.getByText(/2 acceso abierto/)).toBeTruthy()
    expect(screen.getByRole("button", { name: /Explorar estudios \(2\)/ })).toBeTruthy()
    expect(screen.getByRole("button", { name: /APA 7/ })).toBeTruthy()
    expect(screen.getByRole("button", { name: /BibTeX/ })).toBeTruthy()
    expect(screen.getByRole("button", { name: /RIS/ })).toBeTruthy()
  })

  it("renders 3-tab SearchActivityPanel with coverage telemetry and interactive citation graph", async () => {
    const spy = vi.spyOn(apiClient, "getResearchCitationGraph").mockResolvedValue({
      nodes: [
        { id: "W1", title: "Seed", year: 2024, role: "seed" },
        { id: "W2", title: "Follow-up study citing administrative management", year: 2025, citedByCount: 11, role: "citing", doi: "10.1234/cite.1" },
      ],
      edges: [{ from: "W2", to: "W1", type: "cites" }],
      meta: { seeds: 2, nodeCount: 2, edgeCount: 1, provider: "OpenAlex" },
    })
    const activity = makeActivity({
      status: "complete",
      stage: "complete",
      label: "Investigación completada",
      percent: 100,
      selectedCount: 2,
      selectedSources: mockSources,
    })
    render(<SearchActivityPanel activity={activity} onClose={vi.fn()} onSave={vi.fn(async () => {})} />)

    fireEvent.click(screen.getByRole("tab", { name: "Proceso" }))
    expect(screen.getByText("Cobertura por índice")).toBeTruthy()
    expect(screen.getByText("Estrategia ejecutada")).toBeTruthy()

    fireEvent.click(screen.getByRole("tab", { name: "Síntesis" }))
    expect(screen.getByText("Síntesis panorámica")).toBeTruthy()
    expect(screen.getByText("Distribución temporal")).toBeTruthy()

    fireEvent.click(screen.getByRole("button", { name: "Explorar red de citas" }))
    await waitFor(() => expect(spy).toHaveBeenCalledOnce())
    expect(await screen.findByText("Follow-up study citing administrative management")).toBeTruthy()
  })
})

import { describe, expect, it } from "vitest"
import { buildResearchExport, fitResearchOutline, researchArtifactContentSlides, researchArtifactIssue,
  type ResearchArtifactRequest } from "@/lib/research-artifacts"
import { buildResearchFollowUpPrompt } from "@/lib/research-results"
import { documentDelivery, deliverDocumentTurn } from "@/lib/document-delivery"
import type { Chat, Message } from "@/lib/chat-context-integrated"

const request: ResearchArtifactRequest = {
  format: "docx", query: 'Comparar "2 diapositivas"', title: "Cuidados de un bosque", outline: ["Poblaciones", "Frecuencia"],
  sources: Array.from({ length: 12 }, (_, index) => ({
    title: "Estudio " + (index + 1), year: 2023, keyFindings: [{ sentence: "Encuesta de campo" }],
    effects: { sampleSizes: [420] }, doi: "https://doi.org/10.1234/estudio" + index,
    url: "https://papers.example.org/item?token=synthetic-only",
    abstract: "PRIVATE_UNUSED_ABSTRACT", screening: { reasons: ["PRIVATE_UNUSED_SCREENING"] },
  })),
}

describe("approved research exports", () => {
  it("sends only renderer fields, the selected studies and the approved order", () => {
    const body = buildResearchExport(request)
    expect(body.researchExport).toEqual({ query: request.query, title: request.title })
    expect(body.researchSources.map(s => s.title)).toEqual(request.sources.map(s => s.title))
    expect(body.researchSources[11]).toMatchObject({ sampleSize: "420", keyFinding: "Encuesta de campo", doi: "10.1234/estudio11" })
    expect(body.outline).toEqual(request.outline)
    expect(JSON.stringify(body)).not.toMatch(/PRIVATE_UNUSED|synthetic-only|fileIds|attachments/)
    expect(buildResearchFollowUpPrompt(request.query, request.sources)).toContain("12. Estudio 12")
  })
  for (let total = 2; total <= 40; total++) {
    it("reserves the correct cover, agenda and references for " + total, () => {
      const size = researchArtifactContentSlides(total)
      const outline = fitResearchOutline(["Sección 7", "SECCIÓN 7"], size)
      expect(outline.length + 1 + Number(total >= 5) + Number(total >= 7)).toEqual(total)
      expect(new Set(outline.map(item => item.toLowerCase())).size).toEqual(size)
      const body = buildResearchExport({ ...request, format: "pptx", slideCount: total, outline })
      expect(body.researchExport.slideCount).toBe(total)
      expect(body.outline).toEqual(outline)
      expect(body.format).toBe("pptx")
    })
  }

  it("keeps all fields within their independent limits even at maximum length", () => {
    const longest = { ...request, title: "z".repeat(160), query: "q".repeat(1200),
      outline: Array.from({ length: 40 }, (_, i) => "m".repeat(118) + i) }
    const body = buildResearchExport(longest)
    expect(body.prompt.length).toBeLessThanOrEqual(6000)
    expect(body.researchExport.query).toEqual(longest.query)
    expect(body.outline).toEqual(longest.outline)
  })

  it("rejects incomplete or ambiguous instructions without altering the structure", () => {
    for (const change of [
      { title: "z".repeat(161) }, { query: "q".repeat(1201) }, { sources: [...request.sources, { title: "Exceso" }] },
      { outline: ["Una sección", "  una  SECCIÓN "] }, { outline: ["A", "Otra sección"] },
      { outline: ["m".repeat(121)] }, { sources: [] }, { sources: [{ title: "" }] },
      { format: "pptx" as const, slideCount: 7 }, { format: "pptx" as const, slideCount: 3.2 },
    ]) {
      expect(researchArtifactIssue({ ...request, ...change })).toBeTruthy()
      expect(() => buildResearchExport({ ...request, ...change })).toThrow()
    }
  })
})

const key = "operation"
const placeholder = { id: "msg-ai-p", chatId: "a", role: "ASSISTANT", content: "", timestamp: "2026-01-01" } as Message
const file = { type: "doc", filename: "test.docx", downloadUrl: "/api/agent/artifact/abc123" }
const saved = { ...placeholder, id: "answer", metadata: { source: "doc.generate", idempotencyKey: key, questionId: "question" },
  files: [file], content: "Completado" }
const event = { type: "final", file, assistantMessage: saved }
describe("document messages", () => {
  it("keeps a temporary download and warns about an unsaved result", () => {
    const result = documentDelivery({ ...event, persistenceError: { code: "PERSISTENCE_FAILED" } }, placeholder, key)
    expect(result.content).toMatch(/historial.*Descárgalo/)
    expect(result.id).toBe(placeholder.id)
    expect(result.files?.[0].url).toBe(file.downloadUrl)
    expect(result.metadata).toMatchObject({ temporary: true })
  })
  it("does not pretend a file exists or accept a foreign assistant", () => {
    for (const problem of [
      { type: "final", content: "Éxito" }, { ...event, assistantMessage: { ...saved, chatId: "b" } },
      { ...event, assistantMessage: { ...saved, metadata: { idempotencyKey: "other" } } },
      { ...event, type: "error", message: "Error" },
    ]) {
      const result = documentDelivery(problem, placeholder, key)
      expect(result.files).toEqual([])
      expect(result.content).not.toMatch(/Éxito|Completado|listo/)
    }
  })
  it("replaces only the optimistic pair with the matching key across repeated identical requests", () => {
    const answer = documentDelivery({ ...event, assistantMessage: {
      ...saved, metadata: { ...saved.metadata, documentInput: "sources" },
    } }, placeholder, key)
    const user = { ...placeholder, id: "msg-user-1", content: "Crea el informe", role: "USER", metadata: { idempotencyKey: "other" } }
    const chat = { id: "a", messages: [user, { ...user, id: "msg-user-2", metadata: JSON.stringify({ idempotencyKey: key }) }, placeholder] } as Chat
    const next = deliverDocumentTurn(chat, placeholder.id, answer)
    expect(next.messages.map(row => row.id)).toEqual([user.id, "question", "answer"])
    expect(next.messages[1].metadata).toMatchObject({ source: "doc.generate", documentInput: "sources" })
    expect(deliverDocumentTurn(next, placeholder.id, answer)).toBe(next)
    expect(deliverDocumentTurn(chat, placeholder.id, { ...answer, chatId: "other" })).toBe(chat)
    expect(chat.messages[1].id).toBe("msg-user-2")
  })
})

it("renders both agent downloads for the same turn and keeps the partial flag on a saved result", () => {
  const files = ["docx", "xlsx"].map((format, index) => ({
    type: "doc", format, artifactId: "abcd1" + index, filename: "Resultados." + format, url: "/api/agent/artifact/abcd1" + index,
  }))
  const row = { ...saved, files, metadata: { ...saved.metadata, partial: true } }
  const combined = { ...event, file: files[0], files, partial: true, assistantMessage: row }
  const answer = documentDelivery(combined, placeholder, key)
  expect(answer.files?.map(f => f.url)).toEqual(files.map(f => f.url))
  expect(answer.metadata).toMatchObject({ partial: true })
  expect(documentDelivery({ ...combined, files: [files[1], files[0]] }, placeholder, key).files).toEqual([])
  expect(documentDelivery({ ...combined, file: files[1] }, placeholder, key).files).toEqual([])
  const temporary = documentDelivery({ ...combined, assistantMessage: null, persistenceError: {} }, placeholder, key)
  expect(temporary.files).toHaveLength(2)
  expect(temporary.content).toMatch(/Descárgalos/)
})

import { describe, expect, it } from "vitest"
import { documentRevision, documentPromptLinks, isDocumentReply } from "@/lib/document-revisions"

const owner = { role: "USER" }
const prompt = "Corrige el título y agrega el nuevo texto"
const file = { id: "attached-1", name: "Plan.docx" }
const saved = { ...owner, metadata: JSON.stringify({ source: "document-editor" }) }

describe("non-destructive document revision", () => {
  it.each([file.name, "Ventas.xlsx", "Plan.pptx", "Contrato.pdf", "Notas.txt", "Notas.csv"])("pins the named %s", name => {
    const files = [{ ...file, name }]
    expect(documentRevision({ ...saved, files: JSON.stringify(files) }, prompt))
      .toEqual({ kind: "attached", attachments: files, names: [name] })
    expect(documentRevision({ ...owner, files }, prompt)?.kind).toBe("attached")
  })
  it("keeps the order and full explicit selection", () => {
    const other = { artifactId: "aabbbb", name: "Original.xlsx" }
    expect(documentRevision({ ...owner, files: [other, file] }, prompt)).toEqual({
      kind: "attached", attachments: [other, file], names: ["Original.xlsx", file.name],
    })
  })
  it.each([[{}], [null], [file, file], [file, { id: "img", name: "image.jpg" }],
    [{ ...file, id: "temp-1" }], [{ ...file, artifactId: "bad" }],
    [{ ...file, id: "", url: "/api/agent/artifact/abcdef" }], [file, { name: "Hoja.xlsx" }],
  ])("refuses partial or unresolved selections %#", (...files) => {
    expect(documentRevision({ ...saved, files }, prompt)?.kind).toBe("draft")
  })
  it("does not redirect a previous edit without a source to the latest document", () => {
    expect(documentRevision(saved, prompt)).toEqual({ kind: "draft", reason: "selection" })
  })
  it("keeps an approved source list separate from a free-form creation", () => {
    const message = { ...owner, metadata: { source: "doc.generate" } }
    const create = "Crea un Excel de inventario"
    expect(documentRevision(message, create)).toEqual({ kind: "create" })
    expect(documentRevision({ ...message, content: "Crear Word científico · Salud" }, create))
      .toEqual({ kind: "draft", reason: "sources" })
  })
  it.each([["sources", "sources"], ["files", "selection"], ["context", "context"], ["skills", "context"], ["unexpected", "context"]])("requires fresh selection for %s after reload", (documentInput, reason) => {
    const message = { ...owner, metadata: JSON.stringify({ source: "doc.generate", documentInput }) }
    expect(documentRevision(message, "Crea un Word sobre energía")).toEqual({ kind: "draft", reason })
  })
  it("can revise a creation based on the instruction alone", () => {
    const message = { ...owner, metadata: { source: "doc.generate", documentInput: "request" } }
    expect(documentRevision(message, "Crea un Excel de inventario")).toEqual({ kind: "create" })
  })
  it("keeps normal edits and unrelated attachments on their own route", () => {
    expect(documentRevision({ ...owner, files: [{ id: "audio", name: "nota.wav" }] }, "Edita el audio")).toBeNull()
    expect(documentRevision({ ...owner, content: "Hola" }, "Buenos días")).toBeNull()
    expect(documentRevision({ role: "ASSISTANT", files: [file] }, prompt)).toBeNull()
  })
})

describe("document review links", () => {
  const meta = { source: "document-editor", idempotencyKey: "turn" }
  const user = { ...owner, id: "q", chatId: "c", content: "Lo mismo", metadata: meta, files: [file] }
  const answer = { id: "a", chatId: "c", role: "ASSISTANT", metadata: JSON.stringify(meta) }
  const otherRequest = { ...user, id: "other", metadata: { ...meta, idempotencyKey: "other" } }
  it("pairs matching receipts even if another turn contains exactly the same text", () => {
    const rows = [user, otherRequest, answer, { ...answer, id: "b", metadata: otherRequest.metadata }]
    expect([...documentPromptLinks(rows, "c")]).toEqual([["a", "q"], ["b", "other"]])
    expect(documentPromptLinks(rows, null).size).toBe(0)
    expect(isDocumentReply(answer)).toBe(true)
    expect(isDocumentReply(user)).toBe(false)
    expect(isDocumentReply({ ...answer, metadata: { source: "agent-run" } })).toBe(false)
  })
  it("supports explicit creation ids and unkeyed historical pairs", () => {
    const request = { ...user, metadata: { source: "doc.generate" } }
    const reply = { ...answer, metadata: { ...request.metadata, questionId: request.id } }
    expect(documentPromptLinks([request, reply], "c").get("a")).toBe("q")
    expect(documentPromptLinks([request, { ...reply, metadata: request.metadata }], "c").size).toBe(0)
  })
  it.each([
    [{ ...user, chatId: "another" }], [{ ...user, role: "SYSTEM" }], [{ ...user, queued: true }],
    [{ ...user, content: "" }], [{ ...user, metadata: { ...meta, source: "doc.generate" } }],
    [{ ...user, metadata: "{" }], [user, { ...user, id: "conflict" }],
    [user, { ...answer, id: "duplicate" }], [otherRequest], [],
  ])("protects the conversation when a link is missing or ambiguous %#", (...rows) => {
    expect(documentPromptLinks([...rows, answer], "c").size).toBe(0)
  })
  it("requires all identifiers to agree", () => {
    for (const override of [{ idempotencyKey: "different" }, { questionId: "other" }, { streamId: "elsewhere" }]) {
      const rows = [{ ...user, metadata: { ...meta, streamId: "s" } },
        { ...answer, metadata: { ...meta, questionId: user.id, streamId: "s", ...override } }]
      expect(documentPromptLinks(rows, "c").size).toBe(0)
    }
  })
})

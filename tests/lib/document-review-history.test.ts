import { describe, expect, it } from "vitest"
import { shouldAnswerFromExistingDocument, shouldUseExistingDocumentFileContext } from "@/lib/ai-service"
import { resolveDocumentSandboxAdmission as route } from "@/lib/document-sandbox-routing"

const upload = { id: "initial-source", name: "Plan.docx" }
const copy = { format: "docx", artifactId: "abcde12345abcd12", filename: "Plan-copia.docx" }
const messages = [
  { role: "USER", files: [upload] },
  { role: "ASSISTANT", files: JSON.stringify([copy]) },
]

describe("reviewing a Word editing copy", () => {
  it.each([
    "Revisa la última versión del Word sin hacer cambios.",
    "Revisa el Word original sin modificar el archivo.",
    "Compara el Word original con la última copia y señala las diferencias.",
    "Revisa el último Word.",
    "Analiza contradicciones del último Word.",
    "¿Qué cambiarías del último Word?",
    "Revisa el párrafo sin modificar el archivo.",
    "Analiza contradicciones.",
  ])("defers %s to authorized server-side version lookup", prompt => {
    expect(route(prompt, { historyAttachments: [upload, copy] }).route).toBeNull()
    expect(shouldAnswerFromExistingDocument(prompt, messages)).toBe(true)
    expect(shouldUseExistingDocumentFileContext(prompt, messages)).toBe(false)
  })

  it("keeps ordinary uploads, fresh attachments and explicit edits available", () => {
    expect(shouldUseExistingDocumentFileContext("Revisa el Word original.", messages.slice(0, 1))).toBe(true)
    expect(shouldUseExistingDocumentFileContext("Revisa el último Word.", messages.slice(0, 1))).toBe(false)
    expect(shouldUseExistingDocumentFileContext("Revisa los cambios del Word.", [
      messages[0], { role: "ASSISTANT", files: [{ name: "Plan.docx", url: "/api/agent/artifact/abcde12345abcd12" }] },
    ])).toBe(false)
    expect(route("Revisa el último Word y cambia el título.", { attachments: [upload] }))
      .toEqual({ route: "edit", attachments: [upload] })
    expect(route("Compara ambos Word sin cambiar nada.", { attachments: [upload, copy] }).route).toBeNull()
  })
})

import { describe, expect, it } from "vitest"
import { shouldAnswerFromExistingDocument, shouldUseExistingDocumentFileContext } from "@/lib/ai-service"
import { isExplicitDocumentEdit, isNewDocumentCreationRequest } from "@/lib/document-sandbox-client"
import { resolveDocumentSandboxAdmission as route } from "@/lib/document-sandbox-routing"

const attachments = [{ name: "Uno.docx", id: "first-input" }, { name: "Dos.docx", id: "second-input" }]
const history = [{ role: "USER", files: attachments }]

describe("Word feedback and version comparison in chat", () => {
  it.each([
    "Analiza contradicciones.",
    "¿Qué cambiarías del documento y por qué?",
    "Revisa el párrafo sin modificar el archivo.",
    "Revisa los cambios del Word.",
    "Dame comentarios sobre este Word sin editar el archivo.",
    "Revisa el Word y dime si «Y cambia el título» es contradictorio.",
    "Compara exactamente estas dos versiones del Word sin modificar nada.",
    "Compara «Uno.docx» y «Dos.docx».",
    "Compara ambos Word y dime si cambió la conclusión.",
    "No modifiques nada del Word. Analiza las contradicciones.",
    "No cambies nada; solo confirma que lo lees.",
    "No cambies nada, solo confirma que lo lees",
    "No cambiar nada. Confírmame si lo puedes leer.",
  ])("does not propose or start an edit for %s", prompt => {
    expect(isExplicitDocumentEdit(prompt, attachments)).toBe(false)
    expect(route(prompt, { attachments })).toEqual({ route: null, attachments: [] })
    expect(route(prompt, { historyAttachments: attachments })).toEqual({ route: null, attachments: [] })
    expect(shouldAnswerFromExistingDocument(prompt, history)).toBe(true)
  })

  it.each([
    "En el Word, agrega un comentario nativo de revisión en el párrafo 4 que diga «Confirmar con el equipo». No cambies el texto.",
    "Añade un comentario en el párrafo «Plazo» con el texto «Confirmar».",
    "Pon un comentario de revisión al párrafo 2 que diga «Falta una fecha».",
  ])("routes a native comment to the attached Word despite instructions to keep the body intact for %s", prompt => {
    expect(isExplicitDocumentEdit(prompt, [attachments[0]])).toBe(true)
    expect(route(prompt, { attachments: [attachments[0]] })).toEqual({ route: "edit", attachments: [attachments[0]] })
  })

  it("keeps explicit edits, identity, new files and unrelated questions separate", () => {
    for (const prompt of [
      "Revisa este documento y corrige el título.",
      "No cambies nada; devuelve el documento original intacto.",
      "No cambies nada, solo confirma que lo lees y devuelve una copia idéntica.",
      "Agrega un comentario de revisión al párrafo «Plazo» con el texto «Revisar».",
    ]) expect(route(prompt, { attachments }).route, prompt).toBe("edit")

    const creation = "Crea un nuevo Word a partir de los dos adjuntos."
    expect(isNewDocumentCreationRequest(creation)).toBe(true)
    expect(route(creation, { attachments }).route).toBeNull()
    expect(shouldAnswerFromExistingDocument(creation, history)).toBe(false)
    expect(shouldAnswerFromExistingDocument("¿Qué día es hoy?", history)).toBe(false)
    expect(shouldAnswerFromExistingDocument("Compara ambos colores.", history)).toBe(false)
  })

  it.each([
    "No cambies nada; solo confirma que lo lees.",
    "No modifiques nada. Confírmame si lo lees.",
    "Confírmame si lo lees.",
    "CONFIRMAME SI LO LEES",
    "Confírmame si puedes leerlo",
    "Por favor, confirma si la puedes leer.",
  ])("uses the upload only while there is no delivered copy for %s", prompt => {
    const delivered = { role: "ASSISTANT", files: [{ artifactId: "abc123abc123abcd", name: "Copia.docx" }] }
    expect(route(prompt, { attachments }).route).toBeNull()
    expect(route(prompt, { historyAttachments: attachments }).route).toBeNull()
    expect(shouldAnswerFromExistingDocument(prompt, [])).toBe(false)
    expect(shouldAnswerFromExistingDocument(prompt, [{ files: [{ name: "Foto.png" }] }])).toBe(false)
    expect(shouldAnswerFromExistingDocument(prompt, history)).toBe(true)
    expect(shouldUseExistingDocumentFileContext(prompt, history)).toBe(true)
    expect(shouldUseExistingDocumentFileContext(prompt, [...history, delivered])).toBe(false)
  })

  it.each([
    "Confírmame si puedes leerlo en GitHub.",
    "Confirma si lo lees en voz alta.",
    "Confírmame si puedes leerlo en esta página web.",
    "Confirmame si lo lees en la consola.",
    "Confirma si lo lees en mi correo.",
    "Confírmame si lees noticias.",
  ])("does not attach a previous upload to %s", prompt => {
    expect(shouldAnswerFromExistingDocument(prompt, history)).toBe(false)
    expect(shouldUseExistingDocumentFileContext(prompt, history)).toBe(false)
  })
})

import { describe, expect, it } from "vitest"
import { resolveDocumentSandboxAdmission as route } from "@/lib/document-sandbox-routing"
import { documentRevision } from "@/lib/document-revisions"

const file = { id: "attached-1", name: "Local.docx" }
const active = { artifactId: "aa11bb22", name: "Copia.docx" }
const history = { historyAttachments: [file] }
const command = "Cambia solo la 2.ª aparición de «Acta n.º 002, 2.ª mención de S.A.» por «S.A. n.º 03»."

describe("numeric occurrences in a chat follow-up", () => {
  it.each(["2ª aparición", "2.ª aparición", "2.ª ocurrencia", "2.ª mención", "coincidencia n.º 2",
    "aparición n.°2", "0.ª aparición", "2.ª y la 3.ª aparición"])("sends %s to the document resolver", selector => {
    const prompt = command.replace("2.ª aparición", selector)
    expect(route(prompt, history)).toEqual({ route: "edit", attachments: [] })
    expect(route(prompt, { ...history, previewAttachments: [active] })).toEqual({ route: "edit", attachments: [active] })
    expect(route(prompt, { ...history, previewAttachments: [active], attachments: [file] }))
      .toEqual({ route: "edit", attachments: [file] })
    expect(documentRevision({ role: "USER", files: [file] }, prompt))
      .toEqual({ kind: "attached", attachments: [file], names: [file.name] })
    expect(route(prompt, {})).toEqual({ route: null, attachments: [] })
  })

  it("leaves real punctuation, unrelated tasks and quoted examples alone", () => {
    for (const request of [
      "La 2.ª.",
      "¿Qué significa la 2.ª aparición de «A» por «B»?",
      "Explica cómo cambia la 2.ª aparición de «A» por «B».",
      "Cambia el código en la 2.ª aparición de «A» por «B».",
      "Cambia tu respuesta. 2.ª aparición de «A» por «B».",
      "Cambia algo. La 2.ª aparición de «A» por «B».",
      "Cambia la 2.ª foto de «A» por «B».",
      "Cambia la edición S.A. de «A» por «B».",
      "Cambia solo esto. «2.ª aparición» por «n.º 002».",
      "Cambia " + " ".repeat(65) + "la 2.ª aparición de «A» por «B».",
    ]) expect(route(request, history).route, request).toBeNull()
  })
})

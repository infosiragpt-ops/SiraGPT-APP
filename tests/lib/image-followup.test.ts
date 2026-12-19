import { describe, expect, it } from "vitest"
import { isImageEditFollowup, latestAnswerImage } from "@/lib/chat/image-followup"

describe("image follow-up without a tool", () => {
  it("edits the picture on clear edit wording", () => {
    for (const text of ["quiero que sea rectángulo par aportada de Facebook", "cambia el título a HOLA", "hazlo más grande", "quita el fondo", "hazla vertical", "para portada de facebook", "ponle borde celeste"]) {
      expect(isImageEditFollowup(text), text).toBe(true)
    }
  })

  it("leaves every other request to the chat", () => {
    for (const text of ["gracias", "¿qué color tiene el fondo?", "que es un logo", "crea un logo de una cafetería", "hazme un excel con los colores", "ponlo en un word", "cambia de tema", "describe la imagen", "escribe un texto para mi portada en un correo", "explícame la fotosíntesis"]) {
      expect(isImageEditFollowup(text), text).toBe(false)
    }
  })

  it("takes the image of the last answer only", () => {
    const picture = { id: "a1", role: "ASSISTANT", content: "", files: [{ type: "image", fileId: "f1", url: "/uploads/f1.png" }] }
    const user = { id: "u2", role: "USER", content: "más grande" }
    expect(latestAnswerImage([picture, user], "c")?.fileId).toBe("f1")
    expect(latestAnswerImage([picture, { id: "a2", role: "ASSISTANT", content: "Un texto" }, user], "c")).toBeNull()
  })
})

import { describe, expect, it } from "vitest"
import { asksAboutPicture, isAttachedImageEditPrompt, isImageEditFollowup, latestAnswerImage } from "@/lib/chat/image-followup"

describe("image follow-up without a tool", () => {
  it("edits the picture on clear edit wording", () => {
    for (const text of ["quiero que sea rectángulo par aportada de Facebook", "cambia el título a HOLA", "hazlo más grande", "quita el fondo", "hazla vertical", "para portada de facebook", "ponle borde celeste", "ponle un sombrero", "modifícala en estilo acuarela", "edítala con fondo de playa", "quítale las gafas", "hazla en blanco y negro"]) {
      expect(isImageEditFollowup(text), text).toBe(true)
    }
  })

  it("recognizes direct edit instructions for attached images without selecting a tool", () => {
    for (const text of ["quítale el fondo", "ponle un sombrero", "modifícala en estilo acuarela", "edítala con fondo de playa", "cambia el color del fondo a azul", "hazla en blanco y negro"]) {
      expect(isAttachedImageEditPrompt(text), text).toBe(true)
    }
    for (const text of ["describe esta imagen", "¿qué color tiene el fondo?", "cambia de tema", "ponlo en un word", "transcribe la foto"]) {
      expect(isAttachedImageEditPrompt(text), text).toBe(false)
    }
  })

  it("leaves every other request to the chat", () => {
    for (const text of ["gracias", "¿qué color tiene el fondo?", "que es un logo", "crea un logo de una cafetería", "hazme un excel con los colores", "ponlo en un word", "cambia de tema", "describe la imagen", "escribe un texto para mi portada en un correo", "explícame la fotosíntesis"]) {
      expect(isImageEditFollowup(text), text).toBe(false)
    }
  })

  it("answers a question about the picture in words", () => {
    for (const text of ["de la imagen qie te di cual es la respuesta correcta?", "resuelve el ejercicio de la imagen", "dame la respuesta de la imagen", "en la imagen esta el problema, resuelvelo",
      "pasa la imagen a texto", "convierte la foto en una tabla", "Edita solo la zona marcada (izquierda 10 %, arriba 20 %): ¿qué dice aquí?"]) {
      expect(asksAboutPicture(text), text).toBe(true)
      expect(isImageEditFollowup(text), text).toBe(false)
      expect(isAttachedImageEditPrompt(text), text).toBe(false)
    }
    expect(asksAboutPicture("Edita solo la zona marcada (izquierda 10 %, arriba 20 %): cambia el color a azul")).toBe(false)
  })

  it("takes the image of the last answer only", () => {
    const picture = { id: "a1", role: "ASSISTANT", content: "", files: [{ type: "image", fileId: "f1", url: "/uploads/f1.png" }] }
    const user = { id: "u2", role: "USER", content: "más grande" }
    expect(latestAnswerImage([picture, user], "c")?.fileId).toBe("f1")
    expect(latestAnswerImage([picture, { id: "a2", role: "ASSISTANT", content: "Un texto" }, user], "c")).toBeNull()
  })
})

import { describe, expect, it } from "vitest"
import { asksAboutPicture, isAttachedImageEditPrompt, isImageEditFollowup, latestAnswerPicture } from "@/lib/chat/image-followup"

describe("image follow-up without a tool", () => {
  it("edits the picture on clear edit wording", () => {
    for (const text of ["quiero que sea rectángulo par aportada de Facebook", "cambia el título a HOLA", "hazlo más grande", "quita el fondo", "hazla vertical", "para portada de facebook", "ponle borde celeste", "ponle un sombrero", "modifícala en estilo acuarela", "edítala con fondo de playa", "quítale las gafas", "hazla en blanco y negro",
      "escribe feliz dia mama arriba", "que el perro sea negro", "donde dice pollos pon polleria", "define mejor los bordes", "traduce el texto del afiche al ingles", "lo mismo pero en azul", "ahora con sombrero",
      "sacale el fondo", "que diga feliz dia papa", "no me gusta el fondo", "mejorala", "arregla los ojos", "quiero esta foto con fondo blanco", "completa el dibujo", "colorea la imagen", "regenera la imagen",
      "ahora en primer plano", "write \"Happy birthday\" at the top"]) {
      expect(isImageEditFollowup(text), text).toBe(true)
      expect(asksAboutPicture(text), text).toBe(false)
    }
  })

  it("never redraws homework: it is solved in words", () => {
    for (const text of ["hazlo por mi", "hazlo paso a paso", "ponle nota", "ponle la respuesta correcta", "resuelve el ejercicio", "cuantos gatos hay"]) {
      expect(asksAboutPicture(text), text).toBe(true)
      expect(isImageEditFollowup(text), text).toBe(false)
      expect(isAttachedImageEditPrompt(text), text).toBe(false)
    }
  })

  it("recognizes direct edit instructions for attached images without selecting a tool", () => {
    for (const text of ["quítale el fondo", "ponle un sombrero", "modifícala en estilo acuarela", "edítala con fondo de playa", "cambia el color del fondo a azul", "hazla en blanco y negro",
      "arregla la foto", "quiero que mejores la foto", "pon el titulo en texto rojo", "ponme a mi en esta foto", "une estas dos fotos", "quiero esta foto con fondo blanco"]) {
      expect(isAttachedImageEditPrompt(text), text).toBe(true)
    }
    for (const text of ["describe esta imagen", "¿qué color tiene el fondo?", "cambia de tema", "ponlo en un word", "transcribe la foto"]) {
      expect(isAttachedImageEditPrompt(text), text).toBe(false)
    }
  })

  it("reads an order said with courtesy, and leaves the texts of the person alone", () => {
    for (const text of ["¿podrías quitarle el fondo?", "quiero que le pongas un sombrero", "¿lo puedes hacer en azul?", "¿puedes mejorar la calidad de la foto?", "could you remove the background"]) {
      expect(isImageEditFollowup(text), text).toBe(true)
      expect(isAttachedImageEditPrompt(text), text).toBe(true)
    }
    for (const text of ["¿puedes mejorar el texto de mi ensayo?", "¿podrías cambiar el texto de mi carta?", "¿puedes agregar más texto a la explicación?", "cambia el título de mi tesis", "quiero mejorar mi letra", "¿puedes corregir el ejercicio de la foto?", "¿cómo le quito el fondo a una imagen en photoshop?"]) {
      expect(isImageEditFollowup(text), text).toBe(false)
      expect(isAttachedImageEditPrompt(text), text).toBe(false)
    }
  })

  it("leaves every other request to the chat", () => {
    for (const text of ["gracias", "¿qué color tiene el fondo?", "que es un logo", "crea un logo de una cafetería", "hazme un excel con los colores", "ponlo en un word", "cambia de tema", "describe la imagen", "escribe un texto para mi portada en un correo", "explícame la fotosíntesis",
      "completa la tabla", "regenera la respuesta", "arregla el codigo", "quiero la imagen en word"]) {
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

  it("takes the picture of the last answer only, also when it was drawn inside a text answer", () => {
    const picture = { id: "a1", role: "ASSISTANT", content: "", files: [{ type: "image", fileId: "f1", url: "/uploads/f1.png" }] }
    const user = { id: "u2", role: "USER", content: "más grande" }
    const waiting = { id: "a3", role: "ASSISTANT", content: "" }
    const linked = (name: string) => ({ id: "a2", role: "ASSISTANT", content: `Aquí está:\n\n![imagen](/api/agent/artifact/abcdef123456?name=${name})` })
    expect(latestAnswerPicture([picture, user, waiting])).toBe("f1")
    expect(latestAnswerPicture([picture, { id: "a2", role: "ASSISTANT", content: "Un texto" }, user, waiting])).toBeNull()
    expect(latestAnswerPicture([picture, linked("image_1a2b3c4d.png"), user])).toBe("artifact:abcdef123456")
    // A chart made with code is not for the image model.
    expect(latestAnswerPicture([picture, linked("ventas_2026.png"), user])).toBeNull()
  })
})

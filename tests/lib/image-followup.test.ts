import { describe, expect, it } from "vitest"
import { asksAboutPicture, isAttachedImageEditPrompt, isImageEditFollowup, latestAnswerPicture, plainPictureOrder } from "@/lib/chat/image-followup"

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

  it("takes how it should be, its shape and a figure in it for a change of the picture", () => {
    for (const text of ["que sonría", "que tenga 15 velas", "que no se vea la marca de agua", "pon el flyer horizontal", "pon todo en vertical", "pon las fotos en horizontal", "cambia las medidas a 90x50", "cambia el 2x1 por 3x1", "cambia 2024 por 2025",
      "al flyer ponle mi logo", "pon mi página de Facebook en el banner", "tarjeta de cumpleaños", "menú para mi restaurante"]) {
      expect(isImageEditFollowup(text), text).toBe(true)
      expect(isAttachedImageEditPrompt(text), text).toBe(true)
    }
    for (const text of ["cambia las medidas de la foto", "cambia las medidas del flyer", "pon el teléfono 987654321", "pon el precio a 25 en la esquina", "un logo para mi Instagram"]) {
      expect(isImageEditFollowup(text), text).toBe(true)
    }
    for (const text of ["cambia 2026 por 2027 en ambos documentos", "pon 3 ejemplos más", "fondo de pantalla del real madrid para mi compu",
      // Of something else, or one more picture.
      "cambia las medidas de la receta", "pon el teléfono 987654321 en mis contactos", "pon la fecha 12 de mayo en mi calendario", "mi papá cumple 60 años, quiero una tarjeta", "un logo para mi menú"]) {
      expect(isImageEditFollowup(text), text).toBe(false)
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

  it("reads what the words alone order of the pictures of the chat, and of which ones", () => {
    const answer = (id: string, ...names: string[]) => ({ id, role: "ASSISTANT", content: "", files: names.map((name) => ({ type: "image", fileId: name, url: `/uploads/images/${name}.png` })) })
    const chat = [answer("a1", "gato"), answer("a2", "aries", "tauro", "leo")]
    expect(plainPictureOrder("todas en blanco y negro", chat, [])).toEqual({ kind: "edit", pictureIds: ["aries", "tauro", "leo"] })
    expect(plainPictureOrder("la segunda en azul", chat, [])).toEqual({ kind: "edit", pictureIds: ["tauro"] })
    expect(plainPictureOrder("júntalas", chat, [])).toEqual({ kind: "join", pictureIds: ["aries", "tauro", "leo"] })
    expect(plainPictureOrder("vuelve a la original", chat, [])).toEqual({ kind: "again", pictureIds: ["gato"] })
    expect(plainPictureOrder("anima la última", chat, [])).toEqual({ kind: "move", pictureIds: ["leo"] })
    // The ones sent or replied to come first.
    expect(plainPictureOrder("júntalas", chat, ["foto-1", "foto-2"])).toEqual({ kind: "join", pictureIds: ["foto-1", "foto-2"] })
    // One picture alone has nothing to be joined with or to go back to.
    for (const text of ["júntalas", "vuelve a la anterior"]) expect(plainPictureOrder(text, [answer("a1", "gato")], []), text).toBeNull()
    for (const text of ["ahora en azul", "gracias"]) expect(plainPictureOrder(text, chat, []), text).toBeNull()
    expect(plainPictureOrder("júntalas", [], [])).toBeNull()
  })
})

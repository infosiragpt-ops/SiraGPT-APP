import { describe, expect, it } from "vitest"
import { extractSpokenImageSettings, isImageEditFollowup, latestAnswerImage } from "@/lib/chat/image-followup"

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

  it("recognizes attached-image edit phrasing and re-exports spoken image settings", () => {
    expect(isImageEditFollowup("MEJORA ESTA IMAGEN CON COLORES CELESTES COMO LOS DE TURNITIN")).toBe(true)
    expect(extractSpokenImageSettings("quiero que sea rectángulo par aportada de Facebook")).toEqual({
      imageAspectRatio: "16:9",
    })
    expect(extractSpokenImageSettings("hazla vertical para historia de Instagram")).toEqual({
      imageAspectRatio: "9:16",
    })
    expect(extractSpokenImageSettings("pon la imagen horizontal para un post para Facebook")).toEqual({
      imageAspectRatio: "16:9",
    })
    expect(extractSpokenImageSettings("hazla cuadrada para un post para Instagram")).toEqual({
      imageAspectRatio: "1:1",
    })
  })

  it("allows clear image edits mentioning «post para» as destination or «copy» on the picture", () => {
    for (const text of [
      "pon la imagen horizontal para un post para Facebook",
      "pon la imagen horizontal para un post de Facebook",
      "hazla cuadrada para un post para Instagram",
      "hazla cuadrada para una publicación de Instagram",
      "quiero que sea horizontal para un post para Facebook",
      "adapta la imagen para un post para LinkedIn",
      "pásala a 16:9 para un post para Facebook",
      "hazla vertical para un post para Instagram",
      "ponla en 4:5 para un post para Instagram",
      "cambia el copy de la imagen",
      "cambia el copy de la imagen a Promoción 2026",
      "quita el copy de abajo en la imagen",
      "haz más grande el copy de la foto",
      "cambia el copy del banner a Oferta",
      "ponle un copy corto en la imagen",
      "ponle un copy que diga \"Descuento 50%\" a la imagen",
      "borra el copy de esta foto",
      "corrige el copy del afiche",
      "cambia el copy de la portada a Nuevo",
      "en la imagen cambia el copy a Oferta",
      "cambia el copy de la imagen para un post para Facebook",
      "change the copy on the image",
      "make it horizontal for a Facebook post",
    ]) {
      expect(isImageEditFollowup(text), text).toBe(true)
    }
  })

  it("keeps new text/post/copy requests, ambiguous copy edits, and document/media guards on normal chat", () => {
    for (const text of [
      // Ambiguous copy/post edits without explicit picture anchoring
      "cambia el copy",
      "cambia el copy del post",
      "mejora el copy del anuncio",
      "haz más corto el copy",
      "cambia el copy para Facebook",
      "cambia el copy para esta imagen",
      "cambia el copy que acompaña a la imagen",
      "cambia el copy del post para esta imagen",
      "cambia el copy de la publicación de esta imagen",
      "cambia el texto del post para Facebook",
      "cambia el texto del post de Facebook",
      "para un post para Facebook",
      "para un post para Facebook con esta imagen",
      "pon la imagen en un post para Facebook",
      "pon la imagen en un post de Facebook",
      "pon la imagen en una publicación de Instagram",
      "pon esta foto en Facebook",
      // New text / social post / copy writing requests
      "escribe un copy para este post para Facebook",
      "escribe un copy para esta imagen",
      "redacta un copy para publicar esta imagen",
      "dame un copy para Instagram",
      "dame un copy para esta foto",
      "sugiere un copy para la imagen",
      "hazme un post para Facebook con esta imagen",
      "crea un post para LinkedIn sobre esta foto",
      "escribe un post para Facebook sobre esta imagen",
      "redacta un post para Instagram con la imagen",
      "quiero un post para Facebook",
      "necesito un copy para esta imagen",
      "dame un caption y copy para esta imagen",
      "write copy for this image",
      "write a Facebook post for this image",
      // Compound edit + text-post/copy writing requests (must not drop the text request)
      "cambia el copy de la imagen y escribe un post para Facebook",
      "pon la imagen horizontal y redacta un copy para Facebook",
      "cambia el copy de la imagen y hazme un post para Facebook",
      // Document / media / email guards preserved unconditionally
      "pon la imagen en un word para un post para Facebook",
      "cambia el copy de la imagen y ponlo en un word",
      "haz un video horizontal para un post para Facebook",
      "cambia el copy de la diapositiva",
      "cambia el copy del documento",
      "crea una ppt con esta imagen",
      "escribe un texto para mi portada en un correo",
      "envíalo por correo",
    ]) {
      expect(isImageEditFollowup(text), text).toBe(false)
    }
  })

  it("distinguishes text/copy explicitly written ON the picture from external copy, transcription, or post requests", () => {
    for (const text of [
      "escribe Oferta en el copy de la imagen",
      "escribe \"Oferta\" en el copy de la imagen",
      "escribe Oferta en el copy del banner",
      "escribe un copy en la imagen",
      "escríbeme un copy en la imagen",
      "escríbeme Oferta en el copy de la imagen",
      "escríbeme \"Promo 2026\" en la foto",
      "escríbeme HOLA en la imagen",
      "escribe un copy corto en la imagen que diga Oferta",
      "escribe HOLA en la imagen",
      "escribe \"Promo 2026\" en la foto",
      "escribe el título \"Oferta\" en el banner",
      "escribe un título en la portada",
      "escribe \"Contáctanos\" encima de la imagen",
      "escribe Oferta dentro de la imagen",
      "escribe \"50% OFF\" en la parte inferior de la imagen",
      "en la imagen escribe Oferta",
      "en el copy de la imagen escribe Oferta",
      "escribe Oferta en la imagen para un post para Facebook",
      "escribe https://clinica.pe en la imagen",
      "cambia el texto de la imagen a: reserva una cita",
      'cambia el copy de la imagen a "busca tu oferta hoy"',
      "write \"Sale\" on the image",
      "write short copy on the image",
    ]) {
      expect(isImageEditFollowup(text), text).toBe(true)
    }

    for (const text of [
      // External copy / post / text accompanying or about the image
      "escribe un copy para esta imagen",
      "escribe un copy para la imagen",
      "escribe un copy sobre esta imagen",
      "escribe un copy de esta imagen",
      "escribe el copy de la imagen",
      "escribe el copy para la imagen",
      "escribe un texto para la portada",
      "escribe un texto sobre esta imagen",
      "escríbeme un copy para esta imagen",
      "escríbeme un copy sobre esta imagen",
      "escríbeme el copy de la imagen",
      "escríbeme un post para Facebook con esta imagen",
      "escríbeme el texto que aparece en la imagen",
      "escríbeme un copy en la imagen y escríbeme un copy para Facebook",
      "escríbeme un copy en la imagen y ponlo en un word",
      "escribe un post en Facebook con esta imagen",
      "escribe un copy en un post para esta imagen",
      "redacta un copy en la imagen",
      "dame un copy en la imagen",
      "cambia el copy sobre esta imagen",
      // Transcription / reading what is already in the image
      "escribe el texto que aparece en la imagen",
      "escribe el copy que está en la imagen",
      "escribe el copy que sale en la foto",
      "escribe lo que dice la imagen",
      // Compound write-on-image + external copy/post
      "escribe Oferta en el copy de la imagen y escribe un post para Facebook",
      "escribe \"Oferta\" en la imagen y redacta un copy para Instagram",
      "escribe \"Oferta\" en la imagen y escribe un copy para esta imagen",
      "cambia el copy de la imagen y escribe un copy",
      "cambia el copy de la imagen y escribe un copy para Facebook",
      "pon la imagen horizontal y escribe un copy para esta imagen",
      "escribe un copy en la imagen y un post para Facebook",
      "escribe un copy en la imagen y otro copy para Facebook",
      // Document / email guards combined with escribe
      "escribe un texto para mi portada en un correo",
      "escribe en un correo el copy de la imagen",
      "escribe un texto en un word con esta imagen",
      "escribe un copy en la imagen y ponlo en un word",
      "escribe Oferta en el copy del documento",
      "escribe Oferta en la diapositiva",
    ]) {
      expect(isImageEditFollowup(text), text).toBe(false)
    }
  })
})

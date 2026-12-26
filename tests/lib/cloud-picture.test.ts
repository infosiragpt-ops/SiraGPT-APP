import { describe, expect, it } from "vitest"
import { normalizeBackendAssetUrl } from "@/lib/attachment-url"
import { isDrawn, pictureCard, pictureFor, pictureInProgress, savedPicture } from "@/lib/chat/cloud-picture"
import { localTaskCard } from "@/lib/chat/cloud-task"

const photo = { type: "image/png", id: "photo", url: "/uploads/me/photo.png", width: 1200, height: 800 }
const drawn = { type: "image", fileId: "drawn", url: "/uploads/images/drawn.png", aspectRatio: "16:9" }
const messages = [
  { role: "USER", files: [photo] },
  { role: "ASSISTANT", files: JSON.stringify([drawn]) },
]
const nothingSent = { messages, imageIds: [], fileIds: [] }

describe("the picture that a message asks for", () => {
  it("sends the words; the format and the amount in them only shape its card", () => {
    const picture = pictureFor("genera 3 fotos de un bosque, formato vertical", { kind: "draw" }, nothingSent)
    expect(picture).toMatchObject({ aspectRatio: "3:4", imageCount: 3 })
    expect(picture.sourceUrl).toBeUndefined()
    // The server reads the format and the amount from the words.
    expect(picture.request).toEqual({ prompt: "genera 3 fotos de un bosque, formato vertical", operation: "generate" })
    expect(pictureCard("dame 12 imágenes de gatos").imageCount).toBe(12)
    expect(pictureCard("dame 30 imágenes de gatos").imageCount).toBe(12) // what the server makes for one message
  })

  // Luis, 2026-12-24: «le pedí en miniatura y no me dio, debería darme en todos los formatos que le pido».
  it("has the shape and the name of the format that the words ask for", () => {
    const asked = pictureFor("Está perfecto esta última ahora quiero que sea una miniatura para youtube", { kind: "edit", pictureId: "drawn" }, nothingSent)
    expect(asked).toMatchObject({ aspectRatio: "1280:720", label: "miniatura de YouTube · 1280 × 720", imageCount: 1, sourceUrl: expect.stringMatching(/drawn\.png$/) })

    const several = pictureFor("dámela en historia de Instagram y portada de Facebook", { kind: "edit", pictureId: "drawn" }, nothingSent)
    expect(several).toMatchObject({ imageCount: 2, formats: [
      { aspectRatio: "1080:1920", label: "historia de Instagram · 1080 × 1920" },
      { aspectRatio: "1640:624", label: "portada de Facebook · 1640 × 624" },
    ] })
    // A marked zone changes only what is inside it.
    const selection = { x: 1, y: 1, width: 20, height: 20 }
    expect(pictureCard("pon aquí un banner para YouTube", { target: { fileId: "photo", operation: "edit", selection }, source: { id: "photo", url: "/photo.png", name: "photo", width: 1200, height: 800 } }))
      .toMatchObject({ aspectRatio: "1200:800", imageCount: 1 })
  })

  it("changes the picture in view, the one replied to or the one sent, in its own format", () => {
    const inView = pictureFor("ponle un sombrero", { kind: "edit", pictureId: "drawn" }, nothingSent)
    expect(inView).toMatchObject({ aspectRatio: "16:9", sourceUrl: expect.stringMatching(/drawn\.png$/) })
    expect(inView.request).toEqual({ prompt: "ponle un sombrero", fileId: "drawn", operation: "edit", replyToImage: true })

    // «mejora la foto que te mandé ayer», in a new chat: the server finds it.
    const before = pictureFor("mejora la foto que te mandé ayer", { kind: "edit", pictureId: null }, nothingSent)
    expect(before.request).toEqual({ prompt: "mejora la foto que te mandé ayer", operation: "edit" })
    expect(before.sourceUrl).toBeUndefined()

    const replied = { fileId: "photo", operation: "edit" as const, replyToImage: true, aspectRatio: "3:2" }
    expect(pictureFor("más clara", { kind: "edit", pictureId: "drawn" }, { ...nothingSent, replied })).toMatchObject({
      aspectRatio: "3:2", request: { fileId: "photo", replyToImage: true },
    })

    const sent = pictureFor("quítale el fondo", { kind: "edit", pictureId: "photo" }, { ...nothingSent, imageIds: ["photo"], fileIds: ["photo"] })
    expect(sent).toMatchObject({ aspectRatio: "1200:800", sourceUrl: expect.stringMatching(/photo\.png$/) })
    expect(sent.request).toEqual({ prompt: "quítale el fondo", fileId: "photo", referenceFileIds: ["photo"], operation: "edit" })
  })

  it("a new one takes what was sent as reference, and a format is only sent to reframe", () => {
    const ids = Array.from({ length: 10 }, (_, index) => `file-${index}`)
    const { request } = pictureFor("un afiche con estas fotos", { kind: "draw" }, { ...nothingSent, imageIds: ids.slice(0, 2), fileIds: ids })
    expect(request).toEqual({ prompt: "un afiche con estas fotos", fileId: "file-0", referenceFileIds: ids })
    expect(pictureCard("Formato 1:1", { target: { fileId: "drawn", operation: "reframe", aspectRatio: "1:1" } }).request).toMatchObject({ aspectRatio: "1:1" })
    expect(pictureCard("más clara", { target: { fileId: "drawn", operation: "edit", aspectRatio: "1:1" } }).request).not.toHaveProperty("aspectRatio")
    expect(pictureCard("ponle un lazo. Solo en la zona marcada.", { words: "ponle un lazo" }).request).toMatchObject({ userText: "ponle un lazo" })
  })
})

// Luis, 2026-12-25: «debemos predecir todo lo que el usuario le pedirá».
describe("the pictures that a message names", () => {
  const set = ["aries", "tauro", "leo"].map((name) => ({ type: "image", fileId: name, url: `/uploads/images/${name}.png`, width: 1080, height: 1350 }))
  const chat = { messages: [{ role: "ASSISTANT", files: [drawn] }, { role: "ASSISTANT", files: set }], imageIds: [], fileIds: [] }
  const from = (name: string) => expect.stringMatching(new RegExp(`${name}\\.png$`))

  it("the same change to each one has a place for each, over the picture it changes", () => {
    const every = pictureFor("todas en blanco y negro", { kind: "edit", pictureId: "aries", pictureIds: ["aries", "tauro", "leo"] }, chat)
    expect(every.request).toEqual({ prompt: "todas en blanco y negro", operation: "edit", eachFileIds: ["aries", "tauro", "leo"] })
    expect(every).toMatchObject({ imageCount: 3, formats: [
      { aspectRatio: "1080:1350", sourceUrl: from("aries") }, { aspectRatio: "1080:1350", sourceUrl: from("tauro") }, { aspectRatio: "1080:1350", sourceUrl: from("leo") },
    ] })
    // «ponle este logo a todas»: the logo is what goes into them.
    const logo = pictureFor("ponle este logo a todas", { kind: "edit", pictureId: "aries", pictureIds: ["aries", "leo"] }, { ...chat, imageIds: ["photo"], fileIds: ["photo"] })
    expect(logo.request).toEqual({ prompt: "ponle este logo a todas", operation: "edit", eachFileIds: ["aries", "leo"], referenceFileIds: ["photo"] })
  })

  it("one of the chat is changed with what was sent", () => {
    const one = pictureFor("ponle este logo a la segunda", { kind: "edit", pictureId: "tauro", pictureIds: ["tauro"] }, { ...chat, imageIds: ["photo"], fileIds: ["photo"] })
    expect(one).toMatchObject({ imageCount: 1, sourceUrl: from("tauro"), request: { fileId: "tauro", operation: "edit", referenceFileIds: ["photo"] } })
    const alone = pictureFor("la segunda en azul", { kind: "edit", pictureId: "tauro", pictureIds: ["tauro"] }, chat)
    expect(alone).toMatchObject({ sourceUrl: from("tauro"), request: { fileId: "tauro", replyToImage: true } })
  })

  it("several become one, the first being the base", () => {
    const joined = pictureFor("júntalas en una sola imagen", { kind: "join", pictureId: "tauro", pictureIds: ["tauro", "aries", "leo"] }, chat)
    expect(joined.request).toEqual({ prompt: "júntalas en una sola imagen", operation: "edit", fileId: "tauro", referenceFileIds: ["aries", "leo"] })
    expect(joined).toMatchObject({ imageCount: 1, sourceUrl: from("tauro") })
  })

  it("an earlier one is shown at once: nothing is drawn", () => {
    const back = pictureFor("vuelve a la primera", { kind: "again", pictureId: "drawn" }, chat)
    expect(back.request).toEqual({ prompt: "vuelve a la primera", operation: "again", fileId: "drawn" })
    expect(back).toMatchObject({ imageCount: 1, aspectRatio: "16:9", url: from("drawn") })
    expect(back.sourceUrl).toBeUndefined()
    expect(pictureFor("muéstrame otra vez las dos primeras", { kind: "again", pictureId: "aries", pictureIds: ["aries", "tauro"] }, chat))
      .toMatchObject({ imageCount: 2, formats: [{ url: from("aries") }, { url: from("tauro") }], request: { operation: "again", eachFileIds: ["aries", "tauro"] } })
  })

  it("knows what the server makes as a picture", () => {
    for (const kind of ["draw", "edit", "join", "again"] as const) expect(isDrawn({ kind }), kind).toBe(true)
    for (const kind of ["move", "about", "both", "words", "change", "another"] as const) expect(isDrawn({ kind }), kind).toBe(false)
    expect(isDrawn(null)).toBe(false)
  })
})

describe("the card of a picture", () => {
  const picture = { ...pictureCard("un gato"), sourceUrl: "http://interno:5050/uploads/images/drawn.png" }
  const card = (content: string, metadata: unknown = { kind: "image", picture }) => ({ content, metadata: JSON.stringify(metadata) })

  it("shows the picture taking shape until it arrives, fails or is stopped", () => {
    const working = pictureInProgress(card(localTaskCard("Creando la imagen")))
    expect(working?.request.prompt).toBe("un gato")
    // Where the browser sees it, whatever address the server knows.
    expect(working?.sourceUrl).toBe(normalizeBackendAssetUrl("/uploads/images/drawn.png"))
    expect(pictureInProgress(card(localTaskCard("Creando la imagen", "aborted")))).toBeNull()
    expect(pictureInProgress(card("/uploads/images/drawn.png"))).toBeNull()
  })

  it("shows the ones of a set that are ready, as the task tells them", () => {
    const drawing = (pictures: unknown) => "```agent-task-state\n" + JSON.stringify({ steps: [], pictures }) + "\n```"
    const formats = [{ aspectRatio: "1:1" }, { aspectRatio: "1:1" }]
    const set = { kind: "image", picture: { ...pictureCard("dos gatos"), formats } }
    expect(pictureInProgress(card(drawing(undefined), set))?.formats).toMatchObject(formats)
    const told = pictureInProgress(card(drawing([{ aspectRatio: "1:1", label: "Aries", url: "http://interno:5050/uploads/images/aries.png" }, { aspectRatio: "1:1", label: "Tauro" }]), set))
    expect(told?.formats).toMatchObject([{ label: "Aries", url: normalizeBackendAssetUrl("/uploads/images/aries.png") }, { label: "Tauro" }])
    expect(told?.formats?.[1].url).toBeUndefined()
  })

  it("keeps the request once it ended, and is of no other task", () => {
    expect(savedPicture(card("/uploads/images/drawn.png"))?.request).toEqual({ prompt: "un gato" })
    expect(savedPicture(card(localTaskCard("x"), { kind: "speech", picture }))).toBeNull()
    expect(savedPicture(card(localTaskCard("x"), { kind: "image" }))).toBeNull()
    expect(savedPicture(undefined)).toBeNull()
    expect(pictureInProgress(card(localTaskCard("Componiendo música"), { kind: "music" }))).toBeNull()
    expect(pictureInProgress(card("```agent-task-state\n{roto\n```"))).toBeNull()
  })
})

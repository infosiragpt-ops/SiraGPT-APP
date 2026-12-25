import { describe, expect, it } from "vitest"
import { normalizeBackendAssetUrl } from "@/lib/attachment-url"
import { pictureCard, pictureFor, pictureInProgress, savedPicture } from "@/lib/chat/cloud-picture"
import { localTaskCard } from "@/lib/chat/cloud-task"

const photo = { type: "image/png", id: "photo", url: "/uploads/me/photo.png", width: 1200, height: 800 }
const drawn = { type: "image", fileId: "drawn", url: "/uploads/images/drawn.png", aspectRatio: "16:9" }
const messages = [
  { role: "USER", files: [photo] },
  { role: "ASSISTANT", files: JSON.stringify([drawn]) },
]
const nothingSent = { messages, imageIds: [], fileIds: [] }

describe("the picture that a message asks for", () => {
  it("sends the words; the format, amount and quality in them only shape its card", () => {
    const picture = pictureFor("genera 3 fotos de un bosque en 4k, formato vertical", { kind: "draw" }, nothingSent)
    expect(picture).toMatchObject({ aspectRatio: "9:16", imageCount: 3, sourceUrl: undefined })
    // The server reads the format and the amount from the words.
    expect(picture.request).toEqual({ prompt: "genera 3 fotos de un bosque en 4k, formato vertical", operation: "generate", quality: "4K" })
  })

  it("changes the picture in view, the one replied to or the one sent, in its own format", () => {
    const inView = pictureFor("ponle un sombrero", { kind: "edit", pictureId: "drawn" }, nothingSent)
    expect(inView).toMatchObject({ aspectRatio: "16:9", sourceUrl: expect.stringMatching(/drawn\.png$/) })
    expect(inView.request).toEqual({ prompt: "ponle un sombrero", fileId: "drawn", operation: "edit", replyToImage: true })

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
    expect(request).toEqual({ prompt: "un afiche con estas fotos", fileId: "file-0", referenceFileIds: ids.slice(0, 8) })
    expect(pictureCard("Formato 1:1", { target: { fileId: "drawn", operation: "reframe", aspectRatio: "1:1" } }).request).toMatchObject({ aspectRatio: "1:1" })
    expect(pictureCard("más clara", { target: { fileId: "drawn", operation: "edit", aspectRatio: "1:1" } }).request).not.toHaveProperty("aspectRatio")
    expect(pictureCard("ponle un lazo. Solo en la zona marcada.", { words: "ponle un lazo" }).request).toMatchObject({ userText: "ponle un lazo" })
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

  it("keeps the request once it ended, and is of no other task", () => {
    expect(savedPicture(card("/uploads/images/drawn.png"))?.request).toEqual({ prompt: "un gato" })
    expect(savedPicture(card(localTaskCard("x"), { kind: "speech", picture }))).toBeNull()
    expect(savedPicture(card(localTaskCard("x"), { kind: "image" }))).toBeNull()
    expect(savedPicture(undefined)).toBeNull()
    expect(pictureInProgress(card(localTaskCard("Componiendo música"), { kind: "music" }))).toBeNull()
    expect(pictureInProgress(card("```agent-task-state\n{roto\n```"))).toBeNull()
  })
})

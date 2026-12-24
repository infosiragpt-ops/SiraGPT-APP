import { describe, expect, it, vi } from "vitest"
import type { PictureVerdict } from "@/lib/api"
import { codeWordsMeanPicture, readPictureTurn } from "@/lib/chat/picture-intent"

const drawn = { id: "a1", role: "ASSISTANT", content: "", files: [{ type: "image", fileId: "gato-1", url: "/uploads/gato.png" }] }
const said = (content: string, role = "USER") => ({ id: content, role, content })

/** `says` is what the picked model answers; null when it did not. */
async function read(text: string, { messages = [], says = null, ...turn }: { messages?: any[]; says?: PictureVerdict | null; repliedId?: string; attachedIds?: string[] } = {}) {
  const ask = vi.fn(async () => says)
  const verdict = await readPictureTurn(text, { messages, attachedIds: [], ask, ...turn })
  return { verdict, asked: ask.mock.calls.length > 0 }
}

describe("what a message wants with a picture", () => {
  it("does not wait for anyone when the message has nothing to do with a picture", async () => {
    for (const text of ["crea un excelente que pueda medir mis ingresos y gatos", "hazme un chiste", "genera una contraseña segura", "haz una suma de 3 y 5", "cual es la respuesta correcta?", "hola", "crea un word sobre volcanes"]) {
      expect(await read(text), text).toEqual({ verdict: null, asked: false })
    }
    for (const text of ["gracias", "jajaja", "no me gusta"]) {
      expect(await read(text, { messages: [drawn] }), text).toEqual({ verdict: null, asked: false })
      expect(await read(text, { repliedId: "gato-1" }), text).toEqual({ verdict: null, asked: false })
    }
  })

  it("follows the picked model, whatever the words look like", async () => {
    const words: PictureVerdict = { kind: "words", pictureId: null }
    expect(await read("elabora un auto admisorio de demanda", { says: words })).toEqual({ verdict: words, asked: true })
    const edit: PictureVerdict = { kind: "edit", pictureId: "gato-1" }
    expect(await read("cambia el numero de telefono a 999888777", { messages: [drawn], says: edit })).toEqual({ verdict: edit, asked: true })
    const about: PictureVerdict = { kind: "about", pictureId: "foto-1" }
    expect(await read("hazlo por mi", { attachedIds: ["foto-1"], says: about })).toEqual({ verdict: about, asked: true })
  })

  it("a change always carries the picture it changes", async () => {
    const edit: PictureVerdict = { kind: "edit", pictureId: null }
    expect((await read("ahora en azul", { messages: [drawn], says: edit })).verdict).toEqual({ kind: "edit", pictureId: "gato-1" })
    expect((await read("ponle un sombrero", { attachedIds: ["foto-1"], says: edit })).verdict).toEqual({ kind: "edit", pictureId: "foto-1" })
    expect((await read("escribe feliz dia arriba", { says: edit })).verdict).toBeNull()
  })

  it("decides by the words when the model does not answer", async () => {
    const verdict = async (...args: Parameters<typeof read>) => (await read(...args)).verdict
    expect(await verdict("dibuja un gato")).toEqual({ kind: "draw" })
    expect(await verdict("ahora en azul", { messages: [drawn, said("ahora en azul")] })).toEqual({ kind: "edit", pictureId: "gato-1" })
    expect(await verdict("ponle un sombrero", { attachedIds: ["foto-1"] })).toEqual({ kind: "edit", pictureId: "foto-1" })
    expect(await verdict("hazme una caricatura", { attachedIds: ["foto-1"] })).toEqual({ kind: "draw" })
    expect(await verdict("ponle un sombrero", { repliedId: "gato-1" })).toEqual({ kind: "edit", pictureId: "gato-1" })
    expect(await verdict("¿cuántos gatos hay?", { repliedId: "gato-1" })).toEqual({ kind: "about", pictureId: "gato-1" })
    // Not plain enough to spend a picture on it: the chat answers, and it can draw.
    expect(await verdict("hazme una caricatura")).toBeNull()
    expect(await verdict("hazlo por mi", { messages: [drawn] })).toBeNull()
    expect(await verdict("ahora en azul", { messages: [drawn, said("Un texto", "ASSISTANT")] })).toBeNull()
  })

  it("looks back three exchanges, no further", async () => {
    const later = (n: number) => Array.from({ length: n }, (_, i) => said(`mensaje ${i}`, i % 2 ? "ASSISTANT" : "USER"))
    expect((await read("mas grande", { messages: [drawn, ...later(5)] })).asked).toBe(true)
    expect((await read("mas grande", { messages: [drawn, ...later(6)] })).asked).toBe(false)
  })
})

describe("words of programming beside a picture", () => {
  const beside = (text: string, turn: Partial<Parameters<typeof codeWordsMeanPicture>[1]> = {}) =>
    codeWordsMeanPicture(text, { replied: false, files: [], messages: [drawn], hasProject: false, ...turn })
  const photo = { id: "foto-1", fileId: "foto-1", name: "foto.png", type: "image/png" }
  const changes = [
    "agrega la web www.mitienda.com abajo", "agrega el correo y la pagina web", "cambia el nombre de la app", "cambia la web por www.mitienda.com",
    'agrega "descarga la app" abajo', "agrega el logo de github", "corrige la web, es www.mitienda.com", "revisa si la web se lee bien",
    "haz otro igual pero con la web www.mitienda.com", "haz la web más grande", "genera otra versión con el nombre de la app",
  ]

  it("is about the picture: replied to, attached or still in view, with no software to change", () => {
    for (const text of changes) {
      expect(beside(text), text).toBe(true)
      expect(beside(text, { files: [photo], messages: [] }), text).toBe(true)
      expect(beside(text, { replied: true, messages: [], hasProject: true }), text).toBe(true)
    }
    expect(beside("cambia el nombre de la app", { messages: [drawn, said("gracias"), said("De nada.", "ASSISTANT")] })).toBe(true)
  })

  it("is still software with a project, a repository, code or something to build", () => {
    for (const text of changes) {
      expect(beside(text, { hasProject: true }), text).toBe(false)
      expect(beside(text, { messages: [said("hola"), said("Hola.", "ASSISTANT")] }), text).toBe(false)
      expect(beside(text, { files: [photo, { id: "z1", name: "tienda.zip", type: "application/zip" }] }), text).toBe(false)
    }
    for (const text of [
      "crea una pagina web para mi tienda", "hazme una app de tareas", "crea una landing page con esta foto", "desarrolla un sistema de ventas en python",
      "revisa el repositorio https://github.com/acme/tienda", "corrige este codigo:\n```js\nconst a = 1\n```",
    ]) {
      expect(beside(text), text).toBe(false)
      expect(beside(text, { files: [photo], messages: [] }), text).toBe(false)
    }
  })
})

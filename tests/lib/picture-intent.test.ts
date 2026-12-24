import { describe, expect, it, vi } from "vitest"
import type { PictureVerdict } from "@/lib/api"
import { readPictureTurn } from "@/lib/chat/picture-intent"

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

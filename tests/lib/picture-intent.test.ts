import { describe, expect, it, vi } from "vitest"
import type { PictureVerdict } from "@/lib/api"
import { answeredPiece, asksForModel, besidePiece } from "@/lib/chat/cloud-pieces"
import { codeWordsMeanPicture, isPlainlyForTheChat, readPictureTurn, readToolTurn } from "@/lib/chat/picture-intent"
import { detectCodingIntent } from "@/lib/software-build-intent"

const drawn = { id: "a1", role: "ASSISTANT", content: "", files: [{ type: "image", fileId: "gato-1", url: "/uploads/gato.png" }] }
const said = (content: string, role = "USER") => ({ id: content, role, content })

/** `says` is what the picked model answers; null when it did not. */
async function read(text: string, { messages = [], says = null, ...turn }: { messages?: any[]; says?: PictureVerdict | null; repliedId?: string; attachedIds?: string[]; withFiles?: boolean } = {}) {
  const ask = vi.fn(async () => says)
  const verdict = await readPictureTurn(text, { messages, attachedIds: [], ask, ...turn })
  return { verdict, asked: ask.mock.calls.length > 0 }
}

// Luis, 2026-12-25: «no está captando la idea del usuario». Each video, song or audio is paid for.
describe("what a message wants with the video, music or voice tool on", () => {
  const withTool = async (text: string, says: PictureVerdict | null = null) => {
    const ask = vi.fn(async () => says)
    return { kind: (await readToolTurn(text, ask))?.kind ?? "tool", asked: ask.mock.calls.length > 0 }
  }

  it("does not ask what is plain", async () => {
    for (const text of ["crea un video de un perro", "hazme un reel de comida", "me haces un gif de un gato", "crea una canción sobre mi mamá", "crea un audio que diga hola"]) expect(await withTool(text), text).toEqual({ kind: "tool", asked: false })
    for (const text of ["gracias", "me encantó", "ok perfecto", "crea un word con la letra", "agrega una portada al word"]) {
      expect(await withTool(text), text).toEqual({ kind: "words", asked: false })
      expect(isPlainlyForTheChat(text), text).toBe(true)
    }
    for (const text of ["más alegre", "una balada triste sobre el mar", "¿qué acordes tiene?"]) expect(isPlainlyForTheChat(text), text).toBe(false)
  })

  it("follows the picked model, and without its answer only a question or an order to write is words", async () => {
    expect(await withTool("más lento", { kind: "make" })).toEqual({ kind: "tool", asked: true })
    expect(await withTool("hazme un chiste", { kind: "words" })).toEqual({ kind: "words", asked: true })
    expect(await withTool("una portada para el video", { kind: "draw" })).toEqual({ kind: "draw", asked: true })
    for (const text of ["más lento", "un gato bailando en la playa", "otra toma desde arriba", "más alegre", "ponle letra", "una balada triste sobre el mar", "otra"]) expect(await withTool(text), text).toEqual({ kind: "tool", asked: true })
    for (const text of ["¿qué raza es?", "¿qué acordes tiene?", "dame la letra", "hazme un chiste", "crea una página web para mi banda", "gracias, ahora dame la letra", "escribe un correo para mi jefe"]) expect(await withTool(text), text).toEqual({ kind: "words", asked: true })
  })
})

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

  it("a video that is there becomes a GIF without asking anyone", async () => {
    const clip = { id: "v1", role: "ASSISTANT", content: "Video terminado: «un perro»", files: [{ type: "video", operationId: "op-1", status: "completed", filename: "perro.mp4" }] }
    const move = { verdict: { kind: "move", pictureIds: [] }, asked: false }
    expect(await read("pásalo a gif", { messages: [said("un video de un perro"), clip] })).toEqual(move)
    expect(await read("y ahora dámelo en gif porfa", { messages: [drawn, said("anímala"), clip, said("gracias"), said("De nada", "ASSISTANT")] })).toEqual(move)
    // Of another thing, of the picture that came after it, or of what was sent, it is read as always.
    const asked: PictureVerdict = { kind: "move", pictureId: "gato-1" }
    expect(await read("conviértela en gif", { messages: [clip, drawn], says: asked })).toEqual({ verdict: asked, asked: true })
    expect((await read("pásalo a gif", { messages: [clip], attachedIds: ["foto-1"], says: { kind: "move", pictureId: "foto-1" } })).verdict).toMatchObject({ pictureId: "foto-1" })
  })

  it("a change always carries the picture it changes", async () => {
    const edit: PictureVerdict = { kind: "edit", pictureId: null }
    expect((await read("ahora en azul", { messages: [drawn], says: edit })).verdict).toEqual({ kind: "edit", pictureId: "gato-1" })
    expect((await read("ponle un sombrero", { attachedIds: ["foto-1"], says: edit })).verdict).toEqual({ kind: "edit", pictureId: "foto-1" })
    expect((await read("escribe feliz dia arriba", { says: edit })).verdict).toBeNull()
    // The server finds a picture of another chat.
    expect((await read("mejora la foto que te mandé", { says: edit })).verdict).toMatchObject({ kind: "edit" })
    expect((await read("ponle mi logo a la foto que te mandé ayer", { messages: [drawn], says: { kind: "edit", pictureId: "gato-1" } })).verdict).toEqual({ kind: "edit", pictureId: null })
    // The one in view, sent or replied to.
    expect((await read("ponle el logo que te pasé ayer", { messages: [drawn], says: edit })).verdict).toEqual({ kind: "edit", pictureId: "gato-1" })
    expect((await read("mejora la foto que te mandé ayer", { repliedId: "foto-1", says: edit })).verdict).toEqual({ kind: "edit", pictureId: "foto-1" })
  })

  it("carries every picture that the message names", async () => {
    for (const says of [
      { kind: "edit", pictureId: "gato-1", pictureIds: ["gato-1", "gato-2"] }, { kind: "join", pictureId: "gato-2", pictureIds: ["gato-2", "gato-1"] },
      { kind: "again", pictureId: "gato-2" }, { kind: "move", pictureId: "gato-1" },
    ] satisfies PictureVerdict[]) {
      expect((await read("ponlas todas igual", { messages: [drawn], says })).verdict).toEqual(says)
    }
    // Not in this chat: the server finds it, and one that has to move or come back is shown first.
    const before = async (text: string, kind: PictureVerdict["kind"]) => (await read(text, { says: { kind, pictureId: "gato-1" } })).verdict
    expect(await before("anima la foto que te mandé ayer", "move")).toEqual({ kind: "about", pictureId: null })
    expect(await before("junta la foto de mi perro que te mandé ayer con la de mi gato", "join")).toEqual({ kind: "edit", pictureId: null })
  })

  it("seeing a picture again is answered in the chat, without waiting", async () => {
    for (const text of ["muéstrame el logo que te pasé", "pásame otra vez la foto de mi perro", "¿dónde están los dibujos que hicimos?"]) {
      expect(await read(text, { says: { kind: "draw" } }), text).toEqual({ verdict: null, asked: false })
      expect(await read(text, { messages: [drawn], says: { kind: "draw" } }), text).toEqual({ verdict: null, asked: false })
    }
    // Something made with one is for the picked model to say.
    for (const text of ["usa el logo que te pasé en una tarjeta", "crea una tarjeta con mi logo", "ponle mi logo a la foto que te mandé ayer"]) {
      expect(await read(text, { says: { kind: "draw" } }), text).toMatchObject({ verdict: { kind: "draw" }, asked: true })
    }
  })

  it("decides by the words when the model does not answer", async () => {
    const verdict = async (...args: Parameters<typeof read>) => (await read(...args)).verdict
    expect(await verdict("dibuja un gato")).toEqual({ kind: "draw" })
    expect(await verdict("ahora en azul", { messages: [drawn, said("ahora en azul")] })).toEqual({ kind: "edit", pictureId: "gato-1" })
    expect(await verdict("ponle un sombrero", { attachedIds: ["foto-1"] })).toEqual({ kind: "edit", pictureId: "foto-1" })
    expect(await verdict("hazme una caricatura", { attachedIds: ["foto-1"] })).toEqual({ kind: "draw" })
    expect(await verdict("ponle un sombrero", { repliedId: "gato-1" })).toEqual({ kind: "edit", pictureId: "gato-1" })
    expect(await verdict("¿cuántos gatos hay?", { repliedId: "gato-1" })).toEqual({ kind: "about", pictureId: "gato-1" })
    const older = { ...drawn, id: "a0", files: [{ type: "image", fileId: "gato-0", url: "/uploads/gato-0.png" }] }
    expect(await verdict("vuelve a la anterior", { messages: [older, drawn] })).toEqual({ kind: "again", pictureId: "gato-0", pictureIds: ["gato-0"] })
    expect(await verdict("júntalas", { messages: [older, drawn] })).toEqual({ kind: "join", pictureId: "gato-1", pictureIds: ["gato-1", "gato-0"] })
    expect(await verdict("anímala", { messages: [older, drawn] })).toEqual({ kind: "move", pictureId: "gato-1", pictureIds: ["gato-1"] })
    expect(await verdict("quítales el fondo a todas", { attachedIds: ["foto-1", "foto-2"] })).toEqual({ kind: "edit", pictureId: "foto-1", pictureIds: ["foto-1", "foto-2"] })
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

  // What the composer does with both: a message that is not read as code needs nobody to say that it is not.
  const programs = (text: string, turn: Partial<Parameters<typeof codeWordsMeanPicture>[1]> = {}) => detectCodingIntent(text).active && !beside(text, turn)

  it("is about the picture: replied to, attached or still in view, with no software to change", () => {
    for (const text of changes) {
      expect(programs(text), text).toBe(false)
      expect(programs(text, { files: [photo], messages: [] }), text).toBe(false)
      expect(beside(text, { replied: true, messages: [], hasProject: true }), text).toBe(true)
    }
    for (const text of ["cambia el nombre de la app", "agrega la web www.mitienda.com abajo", "haz la web más grande"]) {
      expect(detectCodingIntent(text).active, text).toBe(true)
      expect(programs(text, { messages: [] }), text).toBe(true)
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

describe("a message beside a chart, a plan or a mini app", () => {
  const chart = { id: "c1", role: "ASSISTANT", content: "**Ventas**", files: JSON.stringify([{ type: "viz", format: "mermaid", title: "Ventas", code: "graph TD" }]) }
  const app = { id: "m1", role: "ASSISTANT", content: "**Notas**", files: [{ type: "artifact", title: "Notas", jsx: "const App = 1" }] }

  it("follows the picked model", async () => {
    const change: PictureVerdict = { kind: "change", pictureId: null, piece: "viz" }
    expect(await read("cámbiale el color a rojo", { messages: [chart], says: change })).toEqual({ verdict: change, asked: true })
    expect((await read("gracias", { messages: [chart] })).asked).toBe(false)
  })

  it("decides by the words when the model does not answer", async () => {
    const verdict = async (text: string, turn: Parameters<typeof read>[1] = { messages: [chart] }) => (await read(text, turn)).verdict
    for (const text of ["cámbiale el color a rojo", "agrega abril con 30", "ordénalo de mayor a menor", "ponle título en inglés", "más grande", "quita febrero", "hazlo circular", "quiero que las barras sean moradas", "¿puedes agregar abril con 30?", "conviértelo en líneas"]) {
      expect(await verdict(text), text).toEqual({ kind: "change", piece: "viz" })
    }
    for (const text of ["¿cuál es el mes con más ventas?", "ahora explícame qué es un KPI", "¿por qué bajó en marzo?"]) {
      expect(await verdict(text), text).toEqual({ kind: "words", piece: "viz" })
    }
    // Left to the ordinary way of a message.
    for (const text of ["hazme un chiste", "ahora uno de los gastos", "haz un organigrama de la empresa"]) expect(await verdict(text), text).toBeNull()
    expect(await verdict("dibuja un gato")).toEqual({ kind: "draw" })
    expect((await verdict("agrega un botón para borrar", { messages: [app] }))?.piece).toBe("artifact")
  })

  it("the newest of the two is in view, and files are for a new one", async () => {
    expect((await read("ahora en azul", { messages: [drawn, chart] })).verdict).toEqual({ kind: "change", piece: "viz" })
    expect((await read("ahora en azul", { messages: [chart, drawn] })).verdict).toEqual({ kind: "edit", pictureId: "gato-1" })
    expect((await read("ahora con estos datos", { messages: [chart], withFiles: true })).asked).toBe(false)
  })

  it("goes to whoever makes it", () => {
    const beside = (kind: PictureVerdict["kind"]) => ({ kind, piece: "plan" as const })
    expect(besidePiece("text", beside("change"))).toBe("plan")
    expect(besidePiece("viz", beside("change"))).toBe("plan")
    expect(besidePiece("text", beside("another"))).toBe("plan")
    expect(besidePiece("viz", beside("another"))).toBe("viz")
    expect(besidePiece("webdev", beside("another"))).toBe("webdev")
    // «ahora explícame qué es un KPI» looks like one more chart; a calculation or a file are still what they are.
    expect(besidePiece("viz", beside("words"))).toBe("text")
    expect(besidePiece("math", beside("words"))).toBe("math")
    expect(besidePiece("doc", beside("words"))).toBe("doc")
    // Without one in view nothing changes.
    expect(besidePiece("viz", { kind: "words" })).toBe("viz")
    expect(besidePiece("viz", null)).toBe("viz")
  })

  it("knows what an answer was, also when it failed", () => {
    expect(answeredPiece(chart)).toBe("viz")
    expect(answeredPiece({ content: "GPT 6 Luna no pudo responder", metadata: { source: "agent-task", kind: "plan", status: "error" } })).toBe("plan")
    expect(answeredPiece({ content: "$$4$$", metadata: JSON.stringify({ source: "agent-task", kind: "math" }) })).toBe("math")
    expect(answeredPiece({ content: "", metadata: { source: "agent-task", kind: "music" } })).toBe("music")
    // One from before its kind was kept has only its card.
    expect(answeredPiece({ content: '```agent-task-state\n{"steps":[],"artifacts":[{"kind":"speech","filename":"voz.mp3"}],"done":true}\n```' })).toBe("speech")
    expect(answeredPiece({ content: "", files: [{ type: "video", operationId: "op-1", status: "completed" }] })).toBeNull()
    for (const other of [drawn, undefined, { metadata: { kind: "clarification" } }, { metadata: { kind: "image" } }]) expect(answeredPiece(other)).toBeNull()
  })

  it("words of programming may be about the app in view", () => {
    const beside = { replied: false, files: [], messages: [app], hasProject: false }
    expect(codeWordsMeanPicture("cambia el nombre de la app", beside)).toBe(true)
    expect(codeWordsMeanPicture("cambia el nombre de la app", { ...beside, messages: [] })).toBe(false)
  })
})

describe("something asked for in 3D", () => {
  const model = { id: "a2", role: "ASSISTANT", content: "Aquí está tu zorro.", files: [{ type: "model3d", fileId: "m1", title: "Zorro", url: "/uploads/zorro.glb" }] }

  it("is a 3D model when the picked model says so, of the picture in view", async () => {
    const verdict: PictureVerdict = { kind: "model3d", pictureId: "gato-1" }
    expect(await read("genera esta imagen en 3D", { messages: [drawn], says: verdict })).toEqual({ verdict, asked: true })
    expect(asksForModel(verdict)).toBe(true)
  })

  it("is one too when nobody answers and the words order it", async () => {
    for (const [text, turn, pictureId] of [
      ["quiero que generes esta imagen en 3D", { messages: [drawn] }, "gato-1"], ["conviértelo en 3D", { repliedId: "gato-1" }, "gato-1"],
      ["hazlo en 3D", { attachedIds: ["foto-1"] }, "foto-1"], ["un zorro con mochila en 3D", {}, null], ["ahora un gato en 3D", { messages: [model] }, null],
    ] as const) expect((await read(text, turn as object)).verdict, text).toEqual({ kind: "model3d", pictureId })
    expect((await read("dibuja un gato con estilo 3D")).verdict?.kind).toBe("draw")
    for (const text of ["¿qué es un modelo 3D?", "dame ideas para imprimir en 3D"]) expect(asksForModel((await read(text)).verdict), text).toBe(false)
  })

  it("changes the one in view", async () => {
    expect((await read("ahora en rojo", { messages: [model], says: { kind: "change", piece: "model3d" } })).verdict).toMatchObject({ kind: "change", piece: "model3d" })
    const unread = (await read("cámbiale el color a rojo", { messages: [model] })).verdict
    expect(asksForModel(unread)).toBe(true)
    expect(asksForModel({ kind: "change", piece: "viz" })).toBe(false)
    expect(answeredPiece(model)).toBe("model3d")
    // It is no chart: nothing goes to the maker of charts.
    expect(besidePiece("viz", { kind: "words", piece: "model3d" })).toBe("text")
  })
})

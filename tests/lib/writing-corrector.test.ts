import { readFileSync } from "node:fs"
import path from "node:path"
import { gunzipSync } from "node:zlib"
import { beforeAll, describe, expect, it } from "vitest"

import { reviewTyped, type ReviewOptions } from "@/lib/writing/correct"
import { Lexicon } from "@/lib/writing/lexicon"
import { LiveCorrector } from "@/lib/writing/live-corrector"

let lexicon: Lexicon
beforeAll(async () => {
  const raw = gunzipSync(readFileSync(path.join(process.cwd(), "lib/writing/lexicon.bin")))
  lexicon = await Lexicon.read(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer)
})

/** Types `text` as a person does: reviewed at the end of each word, and when it is sent. */
function typed(text: string, options: ReviewOptions = {}) {
  let out = ""
  const review = (ends: boolean) => {
    out = reviewTyped(out, out.length, lexicon, { language: "es", ...options, ends }).reduceRight((done, { start, end, to }) => done.slice(0, start) + to + done.slice(end), out)
  }
  for (let i = 0; i < text.length; i += 1) {
    out += text[i]
    if (/[\s.,;:!?)]/.test(text[i]) && /\p{L}/u.test(text[i - 1] ?? "")) review(false)
  }
  review(true)
  return out
}

// What people wrote, and what it must become; alone, it must stay.
const SENTENCES: [string, string?][] = [
  ["peor agrégale una Pepsi parada", "pero agrégale una Pepsi parada"],
  ["envie las zapatillas de, cuabdo mande mi mensaje", "envie las zapatillas de, cuando mande mi mensaje"],
  ["no me aparecio cargando la nueva iamgen entonces deberia abirrse siempre cuanod", "no me apareció cargando la nueva imagen entonces debería abrirse siempre cuando"],
  ["como si no ubiera pedido", "como si no hubiera pedido"],
  ["porfabpr el sofware debe hacer caso a mis peticiones de dforma muy avanzada", "por favor el software debe hacer caso a mis peticiones de forma muy avanzada"],
  ["confusion en las repsuestas", "confusión en las respuestas"],
  ["hay que eliminar el selecotr de erramienta de imagen", "hay que eliminar el selector de herramienta de imagen"],
  ["agrega la portada en este docuemto word porfavor", "agrega la portada en este documento word por favor"],
  ["crea un excelente que pueda medir mis ingresos y gatos"],
  ["hay demasiada latencia para escribir tmabien no se por que existe ese error", "hay demasiada latencia para escribir también no sé por qué existe ese error"],
  ["la memoria sacar de la interfas", "la memoria sacar de la interfaz"],
  ["todas las tareas se deben trabajar en la nuve", "todas las tareas se deben trabajar en la nube"],
  ["Está perfecto esta última ahora quiero que sea una miniatura para youtube"],
  ["quiero que estas zapatillas estén en 3d"],
  ["ponlas todas rosadas"],
  ["hola"],
  ["hazme un logo para mi cafeteria", "hazme un logo para mi cafetería"],
  ["que es un kpi?", "qué es un kpi?"],
  ["como se dice gracias en ingles?", "cómo se dice gracias en inglés?"],
  ["necesito un resumen de esta clase"],
  ["el informe esta listo", "el informe está listo"],
  ["esta imagen no me gusta"],
  ["donde esta el archivo?", "dónde está el archivo?"],
  ["haber si puedes hacerlo mejor", "a ver si puedes hacerlo mejor"],
  ["has una imagen de un perro", "haz una imagen de un perro"],
  ["ya has terminado"],
  ["no lo echo de menos"],
  ["ya esta echo", "ya está hecho"],
  ["tequeños con ceviche y una pepsi"],
  ["crea un logo para \"Zapateria Lupita\""],
  ["mi correo es juan.peres@gmail.com"],
  ["abre el archivo informe_finl.docx"],
  ["instala npm y corre el cmd"],
  ["Yupanqui y Quispe firmaron"],
  ["la clase de fisika", "la clase de física"],
  ["make a logo for my coffe shop", "make a logo for my coffee shop"],
  ["i dont know what your doing", "I don't know what you're doing"],
  ["pasalo a pdf", "pásalo a pdf"],
  ["dejalo mas corto", "déjalo más corto"],
  ["agregale un titulo", "agrégale un título"],
  ["quiero mas imagenes", "quiero más imágenes"],
  ["cambia el fondo a azul electrico", "cambia el fondo a azul eléctrico"],
  ["el año pasado"],
  ["mañana te aviso"],
  ["manana te aviso", "mañana te aviso"],
  ["diseño de pagina web", "diseño de página web"],
  ["diseno de pagina web", "diseño de página web"],
  ["no se por que no abre", "no sé por qué no abre"],
  ["no se que hacer", "no sé qué hacer"],
  ["el se fue", "él se fue"],
  ["como estas?", "cómo estás?"],
  ["si, quiero esa", "sí, quiero esa"],
  ["es para mi", "es para mí"],
  ["a mi me gusta", "a mí me gusta"],
  ["que es la fotosintesis", "qué es la fotosíntesis"],
  ["como puedo exportarlo a excel", "cómo puedo exportarlo a excel"],
  ["quenecesito para empezar", "que necesito para empezar"],
  ["quiero que me des un resumen"],
  ["hacelo mas grande", "hacelo más grande"],
  ["podés cambiar el fondo"],
  ["ponle un marco dorado y una sombra suave"],
  ["necesito que sea mas profecional", "necesito que sea más profesional"],
  ["cambia el tamño de la letra", "cambia el tamaño de la letra"],
  ["quiero una portada para mi trabajo de quimica", "quiero una portada para mi trabajo de química"],
  ["gracias, esta muy bonito", "gracias, está muy bonito"],
  ["esta en la carpeta", "está en la carpeta"],
  ["ya esta", "ya está"],
  ["el año que viene vamos ha hacer", "el año que viene vamos a hacer"],
  ["voy ha comer", "voy a comer"],
  ["halla visto", "haya visto"],
  ["espero que halla llegado", "espero que haya llegado"],
  ["tubo un accidente", "tuvo un accidente"],
  ["nose que paso", "no sé qué pasó"],
  ["aver si sale", "a ver si sale"],
  ["la frace esta mal", "la frase está mal"],
  ["quiero editar el documnto", "quiero editar el documento"],
  ["crea una imajen de un perrito", "crea una imagen de un perrito"],
  ["your welcome", "you're welcome"],
  ["its a good idea", "it's a good idea"],
  ["mi telefono no funciona", "mi teléfono no funciona"],
  ["la proxima epoca", "la próxima época"],
  ["un metodo mejor", "un método mejor"],
  ["el es mi hermano", "él es mi hermano"],
  ["eso depende de el", "eso depende de él"],
  ["tengo un credito", "tengo un crédito"],
  ["quiero un cafe con leche", "quiero un café con leche"],
  ["el miercoles viajo", "el miércoles viajo"],
  ["la tecnica del oleo", "la técnica del óleo"],
  ["Pérez y Andrés vinieron"],
  ["fuimos a Mexico"],
  ["tambien quiero agregar", "también quiero agregar"],
  ["despues lo reviso", "después lo reviso"],
  ["el no tener agua es malo"],
  ["yo trabajo en lima"],
  ["me quedo en casa"],
  ["se quedo en casa", "se quedó en casa"],
  ["ayer mande el correo", "ayer mandé el correo"],
  ["quiero que mande el correo"],
  ["ella trabajo mucho", "ella trabajó mucho"],
  ["el trabajo es largo"],
  ["pasame el archivo que te mande", "pásame el archivo que te mande"],
  ["creo que esta listo el video", "creo que está listo el video"],
  ["ya no esta", "ya no está"],
  ["mi jefe quiere que este listo", "mi jefe quiere que esté listo"],
  ["este es el plan"],
  ["cuanto cuesta", "cuánto cuesta"],
  ["porque no abre?", "por qué no abre?"],
  ["no abre porque es viejo"],
  ["a donde vas", "a dónde vas"],
  ["ese es mi papa", "ese es mi papá"],
  ["la papa no me gusta"],
  ["les dejo el archivo"],
  ["como te dije, no es urgente"],
  ["que me recomiendas para mi tesis?", "qué me recomiendas para mi tesis?"],
  ["el que llega primero gana"],
]

describe("the words of a message", () => {
  it.each(SENTENCES)("%s", (written, right = written) => {
    expect(typed(written, /^(?:make|i dont|your|its)/.test(written) ? { language: "en" } : {})).toBe(right)
  })

  it("keeps names, brands and how people talk", () => {
    for (const text of [
      "hazme un logo para lupita", "soy yeison y ella es yuleisy", "la empresa kaeso vende", "un anuncio de rappi y yape", "instala docker en ubuntu",
      "jajaja ok gracias", "necesito 3 msgs", "un reel de 30 segundos", "comida chifa y tiradito", "vos tenés razón", "hacelo vos", "vení mañana",
    ]) expect(typed(text)).toBe(text)
  })

  it("leaves another language alone", () => {
    for (const text of [
      "quero uma imagem de um gato com chapéu", "você pode fazer isso para mim", "je veux une image avec un chat", "voglio una immagine della mia casa", "ich möchte ein Bild mit einer Katze",
    ]) expect(typed(text).split(" ").slice(2)).toEqual(text.split(" ").slice(2))
  })

  it("leaves links, addresses, files, code and quoted text alone, letter by letter", () => {
    for (const text of [
      "mira https://sitio.pe/repsuesta?x=nuve ahora", "escribe a juan.nuve@gmail.com hoy", "abre docuemto_finl.docx ya", "corre `cuabdo()` y listo", "usa /repsuesta y @cuabdo",
      "```\nconst repsuesta = cuabdo\n``` y ya", "que diga \"Zapateria Cuabdo\" en grande", "el EPP y la SUNAT", "el ra\u0301pido an\u0303o de Rau\u0301l",
    ]) expect(typed(text)).toBe(text)
  })

  it("never touches what was pasted, even right before what is typed", () => {
    const pasted = "la repsuesta del docuemto"
    const text = `${pasted} cuabdo `
    expect(reviewTyped(text, text.length, lexicon, { language: "es", pasted: [0, pasted.length] })).toEqual([{ start: 26, end: 32, from: "cuabdo", to: "cuando" }])
  })

  it("answers at once, also at the end of a long text", () => {
    const text = `${"Necesito un resumen de la clase de historia con sus fechas. ".repeat(900)}y la repsuesta `
    const times = Array.from({ length: 20 }, () => {
      const started = performance.now()
      expect(reviewTyped(text, text.length, lexicon, { language: "es" })[0].to).toBe("respuesta")
      return performance.now() - started
    })
    // The fastest is what it costs; the others also measure what else the machine is doing.
    expect(Math.min(...times)).toBeLessThan(40)
  })
})

describe("the message box", () => {
  const conversation: string[] = []
  async function box(enabled = true) {
    localStorage.clear()
    const corrector = new LiveCorrector(async () => ({ lexicon, review: reviewTyped }))
    corrector.configure({ enabled, language: "es", conversation: () => conversation })
    const area = document.body.appendChild(document.createElement("textarea"))
    area.addEventListener("input", (event) => corrector.typed(area, (event as InputEvent).inputType))
    area.focus()
    corrector.prepare(area)
    await new Promise((done) => setTimeout(done, 60))
    const key = (piece: string, inputType = "insertText") => {
      area.setRangeText(piece, area.selectionStart, area.selectionEnd, "end")
      area.dispatchEvent(new InputEvent("input", { bubbles: true, inputType }))
    }
    const settled = () => new Promise((done) => setTimeout(done, 0))
    const type = async (text: string, inputType = "insertText") => {
      for (const piece of inputType === "insertText" ? text : [text]) {
        key(piece, inputType)
        await settled()
      }
    }
    /** Every key before the page has a moment, as on a slow phone. */
    const typeAtOnce = async (text: string) => {
      for (const piece of text) key(piece)
      await settled()
    }
    const backspace = () => {
      const event = new InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "deleteContentBackward" })
      area.dispatchEvent(event)
      return event.defaultPrevented
    }
    return { corrector, area, type, typeAtOnce, backspace }
  }

  it("corrects where the person writes, says it, and Backspace brings the word back for good", async () => {
    const { corrector, area, type, backspace } = await box()
    await type("la kaesa de la nuve ")
    expect(area.value).toBe("la kaesa de la nube ")
    expect(area.selectionStart).toBe(area.value.length)
    expect(corrector.current()).toEqual({ from: "nuve", to: "nube" })
    expect(backspace()).toBe(true)
    expect(area.value).toBe("la kaesa de la nuve ")
    expect(corrector.current()).toBeNull()
    expect(backspace()).toBe(false) // the next one deletes, as always
    await type("y la nuve ")
    expect(area.value).toBe("la kaesa de la nuve y la nuve ")
    expect(JSON.parse(localStorage.getItem("sira:writing:kept")!)).toEqual(["nuve"])
  })

  it("corrects every word of who writes faster than the page", async () => {
    const { corrector, area, type, typeAtOnce, backspace } = await box()
    await typeAtOnce("nesecito un logo para mi cafeteria ")
    expect(area.value).toBe("necesito un logo para mi cafetería ")
    expect(area.selectionStart).toBe(area.value.length)
    expect(corrector.current()).toEqual({ from: "cafeteria", to: "cafetería" })
    expect(backspace()).toBe(true)
    expect(area.value).toBe("necesito un logo para mi cafeteria ")
    // The text grows and shrinks with each correction, and the person goes on.
    await typeAtOnce("porfabor en la nuve y cuabdo pue")
    await type("das")
    expect(area.value).toBe("necesito un logo para mi cafeteria por favor en la nube y cuando puedas")
    // A word that was deleted in the meantime is not looked for.
    area.value = ""
    area.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" }))
    for (const piece of "la nuve ") {
      area.setRangeText(piece, area.selectionStart, area.selectionEnd, "end")
      area.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }))
    }
    area.setRangeText("", 3, 8, "end")
    area.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" }))
    await type("mesa ")
    expect(area.value).toBe("la mesa ")
  })

  it("waits for a keyboard that is still putting the word together", async () => {
    const { area, type } = await box()
    area.dispatchEvent(new CompositionEvent("compositionstart"))
    await type("la nuve ")
    expect(area.value).toBe("la nuve ")
    area.dispatchEvent(new CompositionEvent("compositionend"))
    await type("azul ")
    expect(area.value).toBe("la nube azul ")
  })

  it("corrects the last words as the message leaves, and nothing when it is off", async () => {
    const { corrector, area, type } = await box()
    await type("cambialo porfavor")
    expect(corrector.finish(area.value)).toBe("cámbialo por favor")
    const off = await box(false)
    await off.type("cambialo porfavor ")
    expect(off.area.value).toBe("cambialo porfavor ")
    expect(off.corrector.finish(off.area.value)).toBe("cambialo porfavor ")
  })

  it("leaves the names of the conversation and what was pasted", async () => {
    conversation.push("La tienda se llama Zapatelia.")
    const { area, type } = await box()
    await type("logo de zapatelia ")
    expect(area.value).toBe("logo de zapatelia ")
    await type("con la repsuesta del docuemto", "insertFromPaste")
    await type(" y la nuve ")
    expect(area.value).toBe("logo de zapatelia con la repsuesta del docuemto y la nube ")
    conversation.length = 0
  })
})

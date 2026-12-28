import { describe, expect, it } from "vitest"
import { isEcho, saidSomething, SpokenText } from "@/lib/chat/voice-call-text"

/** The answer as it grows, `step` letters at a time, and all that was said of it. */
function hear(answer: string, step = 5) {
  const spoken = new SpokenText()
  const parts: string[] = []
  for (let end = step; end < answer.length; end += step) parts.push(...spoken.next(answer.slice(0, end), false))
  return [...parts, ...spoken.next(answer, true)]
}

describe("what of an answer can already be said", () => {
  it("says the first sentence at once, joins the short ones and loses no letter", () => {
    const answer = "¡Claro! El Dr. Rojas atiende a las 3.5 horas de viaje. Es lejos. Lleva agua y algo de abrigo para la noche. Sal temprano."
    for (const step of [1, 7, 40]) {
      const parts = hear(answer, step)
      expect(parts[0]).toBe("¡Claro!")
      expect(parts.join("")).toBe(answer)
      expect(parts.some((part) => /Dr\.$|3\.$/.test(part.trim()))).toBe(false)
    }
  })

  it("does not wait for the end of a sentence that never ends", () => {
    const parts = hear(`Primero ${"una palabra tras otra, ".repeat(40)}y ya.`)
    expect(parts.length).toBeGreaterThan(3)
    expect(Math.max(...parts.map((part) => part.length))).toBeLessThanOrEqual(281)
  })

  it("keeps a block of code whole", () => {
    const parts = hear("Mira este ejemplo:\n```js\nconst a = 1; // uno. dos.\n```\nEso es todo.")
    expect(parts.filter((part) => part.includes("```"))).toEqual(["```js\nconst a = 1; // uno. dos.\n```"])
  })

  it("does not say again what it said when the server corrects the answer", () => {
    const spoken = new SpokenText()
    expect(spoken.next("Son las tres de la tarde. Y", false)).toEqual(["Son las tres de la tarde."])
    expect(spoken.next("Son las 3 de la tarde", false)).toEqual([])
    expect(spoken.next("Son las 3 de la tarde aquí. Buen día.", true).join("")).not.toContain("Son las")
  })
})

describe("what the microphone heard", () => {
  it("tells the echo of the call from the person", () => {
    const said = "La capital de Perú es Lima, y está junto al mar."
    expect(isEcho("la capital de Perú es Lima", said)).toBe(true)
    expect(isEcho("¿y cuántas personas viven ahí?", said)).toBe(false)
    expect(isEcho("Lima", said)).toBe(false)
  })

  it("does not take for words what a reader writes over silence", () => {
    for (const nothing of ["", " ", "...", "Subtítulos realizados por la comunidad de Amara.org", "[Música]", "Gracias por ver el video"]) {
      expect(saidSomething(nothing)).toBe(false)
    }
    for (const words of ["Gracias", "Sí.", "Ponme música", "¿Qué hora es?"]) expect(saidSomething(words)).toBe(true)
  })
})

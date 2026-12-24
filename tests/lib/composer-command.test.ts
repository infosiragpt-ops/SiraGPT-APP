import { describe, expect, it } from "vitest"
import { parseSlashPrefix, planCommand, researchQueryIssue } from "@/lib/chat/composer-command"
import { newAcademicSearch } from "@/lib/chat/academic-search"

const base = {
  attachments: 0, coding: false, custom: false, otherTool: false, selectedSkills: false,
  background: true, publicSearch: true, hasAnswer: true, waiting: false,
}
const plan = (input: string, changes: Partial<typeof base> = {}) => planCommand(parseSlashPrefix(input)!, { ...base, ...changes })

describe("command routing before a turn is consumed", () => {
  it("reserves only leading, exact command names", () => {
    expect(parseSlashPrefix("/GOAL  varios\npasos")).toEqual({ command: "goal", remainder: "varios\npasos" })
    for (const other of ["haz /goal", "/goals", "/research/data", "//goal test", "/docx texto"]) {
      expect(parseSlashPrefix(other)).toBeNull()
    }
  })
  it("keeps the goal for the normal task handler and never infers a grant", () => {
    expect(plan("/GOAL Revisar")).toEqual({ prompt: "/goal Revisar" })
    expect(plan("/goal", {})).toHaveProperty("problem")
    for (const restricted of [{ background: false }, { otherTool: true }, { custom: true }]) {
      expect(plan("/goal Revisa", restricted)).toHaveProperty("problem")
    }
  })
  it("summarizes the supplied text, current answer or attachments and leaves an empty thread untouched", () => {
    expect(plan("/summarize").prompt).toContain("última respuesta")
    expect(plan("/summarize", { hasAnswer: false })).toHaveProperty("problem")
    expect(plan("/summarize", { hasAnswer: false, waiting: true }).prompt).toContain("última respuesta")
    expect(plan("/summarize dos párrafos", { attachments: 1 }).prompt).toContain("archivos adjuntos. dos párrafos")
    expect(plan("/summarize Ejemplo:\n/goal Busca", { background: false }).prompt).toMatch(/^Resume [\s\S]+Ejemplo:\n\/goal Busca$/)
  })
  it("uses only the public title and never interprets a command argument as a second command", () => {
    expect(plan("/research Paneles solares")).toEqual({ prompt: "Paneles solares" })
    expect(plan("/research /goal paneles")).toEqual({ prompt: "/goal paneles" })
    expect(plan("/research")).toHaveProperty("problem")
  })
  it.each([
    { attachments: 1 }, { otherTool: true }, { selectedSkills: true },
    { coding: true }, { custom: true }, { publicSearch: false },
  ])("refuses an incompatible research request when %o", options => {
    expect(plan("/research energía", options)).toHaveProperty("problem")
  })
  it.each([
    "a", "x".repeat(501), "correo@cuenta.example", "token=not-real", "api_key:test-data",
    "https://intranet.example.org/record", "adjunto.local/doc", "127.0.0.1",
    "https://doi.org/10.1234/solar?access_token=not-real", "10.1234/solar#private",
    "texto\ncontraseña: demo", "10.1234/token=sample",
  ])("does not let a sensitive or invalid term through (%s)", text => {
    expect(researchQueryIssue(text)).toBeTruthy()
    expect(plan("/research " + text)).toHaveProperty("problem")
  })
  it("preserves a DOI, multilingual query or a requested count", () => {
    const topic = "Compara 10.1234/ABC(9) con\nhttps://doi.org/10.4567/a.b-10"
    expect(plan("/research " + topic)).toEqual({ prompt: topic })
    expect(plan("/research 太阳能")).toEqual({ prompt: "太阳能" })
    expect(newAcademicSearch("a", "b", "c", "d", "tema", true).topK).toBe(25)
    expect(newAcademicSearch("a", "b", "c", "d", "tema").topK).toBe(10)
    expect(newAcademicSearch("a", "b", "c", "d", "tres estudios", true).topK).toBe(3)
  })
})

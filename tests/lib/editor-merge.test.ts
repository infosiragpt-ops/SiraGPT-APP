import { describe, expect, it } from "vitest"
import { EDITOR_MAX_BYTES, planEditorMerge, resolveEditorMerge, proposeEditorMerge as merge } from "@/lib/agentes-coding/editor-merge"

describe("propuesta local de tres versiones de Coding", () => {
  it("conserva BOM, CRLF, Unicode, tabuladores y última línea sin salto", () => {
    const base = "\uFEFFuno\r\n\tdos\r\n💡 fin"
    const a = base.replace("uno", "otoño")
    const b = base.replace("dos", "valle")
    expect(merge(base, a, b)).toBe("\uFEFFotoño\r\n\tvalle\r\n💡 fin")
    expect(merge(base, b, a)).toBe(merge(base, a, b))
  })

  it("incorpora varios bloques y evita duplicar una inserción idéntica", () => {
    const base = "a\nb\nc\nd\ne\nf\ng\nh\n"
    const a = "1\na\nb\nc\nd\ne\nG\nh\n"
    const b = "1\na\nb\n3\nd\ne\nf\ng\nh\n9\n"
    const target = "1\na\nb\n3\nd\ne\nG\nh\n9\n"
    expect(merge(base, a, b)).toBe(target)
    expect(merge(base, b, a)).toBe(target)
  })

  it("rechaza solapamientos, inserciones competidoras y desplazamientos dudosos", () => {
    const base = "a\nb\nc\nd\n"
    for (const [a, b] of [
      ["a\n2\nc\nd\n", "a\n3\nc\nd\n"],
      ["a\nc\nd\n", "a\n3\nc\nd\n"],
      ["a\nx\nb\nc\nd\n", "a\ny\nb\nc\nd\n"],
      ["a\nx\nb\nc\nd\n", "a\n3\nc\nd\n"],
      ["b\na\nc\nd\n", "a\nb\nc\n4\n"],
      ["a\r\nb\r\nc\r\nd\r\n", "a\nb\nc\n4\n"],
    ]) {
      expect(merge(base, a, b)).toBeNull()
      expect(merge(base, b, a)).toBeNull()
    }
    expect(merge("a\na\n", "a\n", "b\na\n")).toBeNull()
  })

  it("no conserva bloques borrados ni añade contenido en casos triviales", () => {
    expect(merge("", "nuevo", "nuevo")).toBe("nuevo")
    expect(merge("original", "", "original")).toBe("")
    expect(merge("original", "original", "")).toBe("")
    expect(merge("a\nb\nc\n", "b\nc\n", "a\nb\n")).toBe("b\n")
  })

  it("comprueba por exhaustión los pares de reemplazos independientes en seis líneas", () => {
    const base = ["a", "b", "c", "d", "e", "f"]
    const text = (local: number, remote: number) => base.map((line, i) =>
      (local & (1 << i) ? "local " : remote & (1 << i) ? "proyecto " : "") + line + "\n").join("")
    for (let a = 0; a < 64; a++) {
      for (let b = 0; b < 64; b++) {
        expect(merge(text(0, 0), text(a, 0), text(0, b))).toBe(a & b ? null : text(a, b))
      }
    }
  })

  it("limita el trabajo y rechaza una combinación mayor que el editor en bytes", () => {
    const block = "á".repeat(EDITOR_MAX_BYTES / 3)
    expect(merge("a\nb\n", block + "\nb\n", "a\n" + block)).toBeNull()
    const large = "\n".repeat(25_001)
    expect(merge(large, "a" + large, large + "b")).toBeNull()
  })
})

describe("revisión local por bloques", () => {
  it("incorpora los cambios compatibles y pide una respuesta explícita para cada conflicto", () => {
    const base = "\ufeffA\r\nb\r\nc\r\nd\r\ne\r\nf\r\ng"
    const mine = base.replace("A", "á").replace("c", "C1").replace("g", "G1")
    const remote = base.replace("c", "C2").replace("e", "💡").replace("g", "G2")
    const plan = planEditorMerge(base, mine, remote)!
    expect(plan.conflicts).toEqual([
      { start: 2, end: 3, base: "c\r\n", draft: "C1\r\n", project: "C2\r\n" },
      { start: 6, end: 7, base: "g", draft: "G1", project: "G2" },
    ])
    expect(plan.lineEnding).toBe("\r\n")
    expect(resolveEditorMerge(plan, [])).toBeNull()
    expect(resolveEditorMerge(plan, [undefined, "G2"])).toBeNull()
    expect(resolveEditorMerge(plan, ["", "G2", "foo"])).toBeNull()
    expect(resolveEditorMerge(plan, ["", "G2"])).toBe("\ufeffá\r\nb\r\nd\r\n💡\r\nf\r\nG2")
    expect(resolveEditorMerge(plan, ["C1\r\n", "G3"])).toBe("\ufeffá\r\nb\r\nC1\r\nd\r\n💡\r\nf\r\nG3")
  })

  it("agrupa un cambio que cubre varios cambios de la otra versión sin perder líneas intermedias", () => {
    const base = "a\nb\nc\nd\ne\nf\n"
    const mine = "a\nB\nc\nD\ne\nf\n"
    const remote = "a\nLargo\ne\nf\n"
    for (const [a, b] of [[mine, remote], [remote, mine]]) {
      const plan = planEditorMerge(base, a, b)!
      expect(plan.conflicts).toHaveLength(1)
      expect(plan.conflicts[0].base).toBe("b\nc\nd\n")
      expect(resolveEditorMerge(plan, [plan.conflicts[0].draft])).toBe(a)
      expect(resolveEditorMerge(plan, [plan.conflicts[0].project])).toBe(b)
    }
  })

  it("representa inserciones, eliminaciones y texto repetido sin fabricar marcadores", () => {
    const plan = planEditorMerge("a\nb\n", "a\n1\nb\n", "a\n2\nb\n")!
    expect(plan.conflicts).toEqual([{ start: 1, end: 1, base: "", draft: "1\n", project: "2\n" }])
    expect(resolveEditorMerge(plan, ["1\n2\n"])).toBe("a\n1\n2\nb\n")
    const repeated = planEditorMerge("a\na\n", "a\n", "b\na\n")!
    expect(resolveEditorMerge(repeated, ["b\na\n"])).toBe("b\na\n")
    const deletion = planEditorMerge("a\nb\nc\n", "a\nc\n", "a\nB\nc\n")!
    expect(deletion.conflicts[0].draft).toBe("")
    expect(resolveEditorMerge(deletion, [""])).toBe("a\nc\n")
  })

  it("no propone resolver a ciegas reordenamientos ni exceder el límite al combinar", () => {
    expect(planEditorMerge("a\nb\nc\n", "b\na\nc\n", "a\nb\nC\n")).toBeNull()
    const plan = planEditorMerge("a\nb\n", "a\n1\n", "a\n2\n")!
    expect(resolveEditorMerge(plan, ["💡".repeat(EDITOR_MAX_BYTES / 4)])).toBeNull()
    const versions = ["a", "b", "c"].map(label =>
      Array.from({ length: 257 }, (_, index) => label + index + "\nshared" + index + "\n").join(""))
    expect(planEditorMerge(versions[0], versions[1], versions[2])).toBeNull()
  })
})

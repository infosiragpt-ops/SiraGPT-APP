import { describe, expect, it } from "vitest"
import { changeRuns, filename } from "@/lib/documents/model"
import { cellValue, columnName, decodeText, editText, makeText, parseRows, slideOutline } from "@/lib/documents/structured-text"

const bytes = (text: string) => new TextEncoder().encode(text).buffer as ArrayBuffer
function read(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(new TextDecoder("utf-8", { ignoreBOM: true }).decode(reader.result as ArrayBuffer))
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(blob)
  })
}

describe("precise replacement in styled runs", () => {
  it("edits only the chosen occurrence even across runs, including a surrogate pair", () => {
    expect(changeRuns(["Lima ", "azul", " • Li", "ma ", "azul"], "Lima azul • Lima coral")).toEqual(["Lima ", "azul", " • Li", "ma ", "coral"])
    expect(changeRuns(["móvil ", "🌱", " fin"], "móvil 🌻 fin")).toEqual(["móvil ", "🌻", " fin"])
    expect(changeRuns(["a", "matiza", "do", " bien"], "aquí bien")).toEqual(["a", "quí", "", " bien"])
  })

  it("keeps a multiword replacement and suffix on the original styled run", () => {
    expect(changeRuns(["Dos. ", "Árbol", " € 24.30\tÑ"], "Dos. Azul 27 € 24.30\tÑ")).toEqual(["Dos. ", "Azul 27", " € 24.30\tÑ"])
    expect(changeRuns(["Hoy ", "Árbol", " € ", "lunes"], "Hoy Azul 27 € martes")).toEqual(["Hoy ", "Azul 27", " € ", "martes"])
    expect(changeRuns(["Hoy ", "Árbol", " termina"], "Hoy Árboles termina")).toEqual(["Hoy ", "Árboles", " termina"])
    expect(changeRuns(["Hoy ", "12", "% restante"], "Hoy 123% restante")).toEqual(["Hoy ", "123", "% restante"])
    expect(changeRuns(["Hoy ", "Árbol", " termina"], "Hoy Nuevo Árbol termina")).toEqual(["Hoy ", "Nuevo Árbol", " termina"])
  })

  it("keeps interior words styled when one review changes several places in the same paragraph", () => {
    expect(changeRuns(["Norte ", "importante", " Norte"], "Sur importante Sur"))
      .toEqual(["Sur ", "importante", " Sur"])
    expect(changeRuns(["Mañana ", "🌱 café", " y ", "té", " muy tarde"], "Hoy 🌱 café y té para todos"))
      .toEqual(["Hoy ", "🌱 café", " y ", "té", " para todos"])
    expect(changeRuns(["1 ", "este ", "es ", "otro ", "1"], "123 este es otro 123"))
      .toEqual(["123 ", "este ", "es ", "otro ", "123"])
  })

  it("admits all insertion, deletion and replacement boundaries without losing characters", () => {
    const original = "ábc.def"
    for (let first = 0; first <= original.length; first++) {
      for (let last = first; last <= original.length; last++) {
        const next = original.slice(0, first) + "🌏" + original.slice(last)
        for (let split = 0; split <= original.length; split++) {
          const result = changeRuns([original.slice(0, split), "", original.slice(split)], next)
          expect(result.join("")).toBe(next)
          expect(result.length).toBe(3)
        }
      }
    }
  })

  it("does not reuse the original filename or allow control characters and paths", () => {
    expect(filename("informe.docx", "docx", true)).toBe("informe-v2.docx")
    expect(filename("../revisión\u202e.pdf", "pdf", true)).not.toMatch(/[\\/\u202e]/)
    expect(filename("Plan 2.5", "docx")).toBe("Plan 2.5.docx")
  })
})

describe("structured input and copies", () => {
  it("parses quoted headers, multiline values and trailing empty cells", () => {
    expect(parseRows('Nombre;Notas;Valor\r\n"Á;B";"dos\nlíneas";\r\n"quote""";2;3\r\n')).toEqual([
      ["Nombre", "Notas", "Valor"], ["Á;B", "dos\nlíneas", ""], ['quote"', "2", "3"],
    ])
    expect(parseRows("a\tb\tc\nuno\t2\t3")).toEqual([["a", "b", "c"], ["uno", "2", "3"]])
    expect(() => parseRows('"no cerrado,1')).toThrow("invalidTable")
    expect([1, 26, 27, 52, 53, 702, 703].map(columnName)).toEqual(["A","Z","AA","AZ","BA","ZZ","AAA"])
  })

  it("retains quote style, BOM and line endings for unaffected CSV cells in every copy", async () => {
    const original = '\ufeffCiudad;Nota\r\n"Lima";"a; b"\r\n"Lima";"otro"\r\n'
    const input = bytes(original)
    const copy = editText("csv", input)
    expect(copy.blocks[4]).toMatchObject({ location: "A3", text: "Lima" })
    const first = await copy.save(new Map([[4, 'Sur "2"; Norte']]))
    expect(await read(first)).toBe(original.replace('"Lima";"otro"', '"Sur ""2""; Norte";"otro"'))
    expect(await read(await copy.save(new Map([[2, "Quito"]])))).toBe(original.replace("Lima", "Quito"))
    expect(new Uint8Array(input)).toEqual(new Uint8Array(bytes(original)))
    await expect(copy.save(new Map([[2, "=WEBSERVICE(A1)"]]))).rejects.toThrow("formula")
    await expect(copy.save(new Map([[0, copy.blocks[0].text]]))).rejects.toThrow("noContent")
  })

  it.each([
    [";", "Sede, ciudad"],
    [",", "Sede; ciudad; país"],
    ["\t", "Sede; ciudad"],
    [";", "Sede\tciudad\tpaís"],
  ])("keeps the CSV delimiter %j after editing a header to %j", async (delimiter, title) => {
    const original = "\ufeffSede" + delimiter + "Visitas\r\nNorte" + delimiter + "42\r\nSur" + delimiter + "37\r\n"
    const input = bytes(original)
    const doc = editText("csv", input)
    const result = await read(await doc.save(new Map([[0, title]])))
    expect(result).toBe(original.replace("Sede", '"' + title + '"'))
    expect(editText("csv", bytes(result)).blocks).toEqual([{ ...doc.blocks[0], text: title }, ...doc.blocks.slice(1)])
    expect(decodeText(input)).toBe(original)
  })

  it.each([
    ["csv", ""], ["csv", "\r\n"], ["tsv", ""], ["tsv", "\n"],
  ])("keeps a cleared single-cell last row in %s with line ending %j", async (format, end) => {
    const original = "Sede\r\nNorte\r\nSur" + end
    const input = bytes(original)
    const doc = editText(format, input)
    const result = await read(await doc.save(new Map([[2, ""]])))
    expect(result).toBe(original.replace("Sur", '""'))
    expect(editText(format, bytes(result)).blocks).toEqual([...doc.blocks.slice(0, 2), { ...doc.blocks[2], text: "" }])
    expect(decodeText(input)).toBe(original)
  })

  it("preserves unambiguous fields and empty trailing columns without extra quoting", async () => {
    const doc = editText("csv", bytes("Sede;Visitas\nNorte;42"))
    const result = await read(await doc.save(new Map([[2, "Norte, Perú"], [3, ""]])))
    expect(result).toBe("Sede;Visitas\nNorte, Perú;")
    expect(editText("csv", bytes(result)).blocks.map(block => block.text)).toEqual(["Sede", "Visitas", "Norte, Perú", ""])
  })

  it("keeps numbers numeric while preserving identifiers and opt-in arithmetic formulas", () => {
    expect(cellValue("00037")).toBe("00037")
    expect(cellValue("12345678901234567")).toBe("12345678901234567")
    expect(cellValue("-2.25")).toBe(-2.25)
    expect(cellValue("=SUM(A1:B2)")).toBe("=SUM(A1:B2)")
    expect(cellValue("=SUM(A1:B2)", true)).toEqual({ formula: "SUM(A1:B2)" })
    expect(cellValue("=A2*B2", true)).toEqual({ formula: "A2*B2" })
    for (const v of ["=HYPERLINK(A1)", "=1+WEBSERVICE(A1)", "=cmd|DDE", "=[2]Sheet1!A1", "=1+(", "=XFE1", "=1+", "=99999999999999999999"]) {
      expect(() => cellValue(v, true), v).toThrow("formula")
    }
  })

  it("rejects invalid data and never evaluates user source", async () => {
    expect(() => makeText("json", '{"a":')).toThrow("invalidJson")
    expect(() => makeText("xml", '<!DOCTYPE a><a/>')).toThrow()
    expect(() => makeText("csv", 'a,b\n+SUM(A1),2')).toThrow("formula")
    expect(() => decodeText(Uint8Array.of(0xff, 0x00, 0x7e).buffer)).toThrow("encoding")
    const editor = editText("sps", bytes("DATA LIST.\r\nEXECUTE.\r\n"))
    expect(await read(await editor.save(new Map([[0, "DATA LIST.\n* Nota.\nEXECUTE.\n"]])))).toBe("DATA LIST.\r\n* Nota.\r\nEXECUTE.\r\n")
    expect(await read(makeText("html", "<h1>Hola</h1>"))).toBe("<h1>Hola</h1>")
  })

  it("understands an explicit slide break and fails honestly on an overflowing title", () => {
    expect(slideOutline("# Datos\n- Uno\n- Dos\n---\n# Cierre\nGracias")).toEqual([
      { title: "Datos", lines: ["Uno", "Dos"] }, { title: "Cierre", lines: ["Gracias"] },
    ])
    expect(() => slideOutline("a".repeat(300))).toThrow("invalidSlides")
  })
})

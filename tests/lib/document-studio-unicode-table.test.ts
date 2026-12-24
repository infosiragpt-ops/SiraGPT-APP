import { describe, expect, it } from "vitest"
import { MAX_CHARS } from "@/lib/documents/model"
import { decodeText, editText } from "@/lib/documents/structured-text"
import { openDocumentBytes } from "@/lib/documents/studio"

const encoded = (text: string, big: boolean) => {
  const result = Buffer.from("\uFEFF" + text, "utf16le")
  if (big) result.swap16()
  return Uint8Array.from(result).buffer
}

function read(file: Blob) {
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(file)
  })
}

describe("Unicode table imports from spreadsheets", () => {
  for (const big of [false, true]) {
    const order = big ? "BE" : "LE"
    it("edits one quoted region and retains every other code unit of a UTF-16 " + order + " TSV", async () => {
      const input = 'Código\tLocalidad\tNota\r\n00123\t"Piura"\t"uno\r\ndos"\r\n00666\t"Piura"\t✅\n'
      const bytes = encoded(input, big)
      const doc = await openDocumentBytes("tabla.TSV", bytes)
      expect(doc.blocks.map(block => block.text)).toEqual([
        "Código", "Localidad", "Nota", "00123", "Piura", "uno\ndos", "00666", "Piura", "✅",
      ])
      const result = await read(await doc.save(new Map([[7, 'Łódź\t"🌎"']])))
      const expected = input.replace('"Piura"\t✅', '"Łódź\t""🌎"""\t✅')
      expect(new Uint8Array(result)).toEqual(new Uint8Array(encoded(expected, big)))
      const reopened = editText("tsv", result)
      expect(reopened.blocks[7]).toMatchObject({ text: 'Łódź\t"🌎"', location: "B3" })
      await expect(doc.save(new Map([[7, "=1+3"]]))).rejects.toThrow()
      expect(new Uint8Array(bytes)).toEqual(new Uint8Array(encoded(input, big)))
    })

    it("uses the original CSV delimiter and preserves blanks, zeros and decimal commas " + order, async () => {
      const text = 'Código;Precio;Nota\r\n001;3,40;\r\n'
      const doc = editText("csv", encoded(text, big))
      const result = await read(await doc.save(new Map([[5, "descuento; mañana"]])))
      expect(new Uint8Array(result)).toEqual(new Uint8Array(encoded('Código;Precio;Nota\r\n001;3,40;"descuento; mañana"\r\n', big)))
      expect(editText("csv", result).blocks.map(b => b.text)).toEqual(["Código", "Precio", "Nota", "001", "3,40", "descuento; mañana"])
    })

    it("keeps mixed line endings in a plain UTF-16 " + order + " report and opts out of UTF-8-only formats", async () => {
      const input = encoded("métrica\r\nuno\rdos\ntres", big)
      const copy = editText("txt", input)
      const result = await read(await copy.save(new Map([[0, "métrica\nuno\n🌲\ntres"]])))
      expect(new Uint8Array(result)).toEqual(new Uint8Array(encoded("métrica\r\nuno\r🌲\ntres", big)))
      expect(() => decodeText(input)).toThrow("encoding")
      for (const extension of ["json", "qdc", "xml", "ipynb", "html"]) {
        await expect(openDocumentBytes("archivo." + extension, input)).rejects.toThrow()
      }
    })
  }

  it("does not guess the encoding of malformed or ambiguous input", () => {
    for (const bytes of [
      [255, 254, 65], [254, 255, 0xd8, 0], [255, 254, 0, 0xdc], [65, 0, 66, 0],
      [255, 254, 0, 0, 65, 0, 0, 0], [255, 254, 97, 0, 0, 0, 98, 0], [0xe9, 0x2c, 65],
    ]) expect(() => editText("tsv", Uint8Array.from(bytes).buffer)).toThrow("encoding")
  })

  it("counts the complete result, including delimiters, before creating an unreadable copy", async () => {
    const input = ("a".repeat(999) + "\n").repeat(999) + "b"
    expect(input.length).toBeLessThan(MAX_CHARS)
    for (const bytes of [encoded(input, false), Uint8Array.from(Buffer.from(input)).buffer]) {
      const doc = editText("tsv", bytes)
      await expect(doc.save(new Map([[999, "b".repeat(1200)]]))).rejects.toThrow("limit")
    }
  })
})

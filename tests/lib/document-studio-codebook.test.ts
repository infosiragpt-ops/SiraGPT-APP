import { expect, it } from "vitest"
import { codebook, codeTree } from "@/lib/documents/codebook"
import { createDocument, openDocumentBytes } from "@/lib/documents/studio"

const parent = "e70fb1cf-b5a7-4461-ab97-b1d43ab8d481"
const child = "b7b43c40-64b5-4909-8d3d-a719192bde9f"
const source = codebook(codeTree([
  ["Código", "GUID", "Padre"], ["Región", parent, ""], ["Sur", child, "Región"],
]))
const bytes = (value: string) => new TextEncoder().encode(value).buffer as ArrayBuffer
function read(blob: Blob): Promise<ArrayBuffer> {
  if (blob.arrayBuffer) return blob.arrayBuffer()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(blob)
  })
}

it.each([parent, parent.toUpperCase(), "not-a-guid", ""])("rejects conflicting or malformed declared QDC IDs (%s) before writing", async id => {
  const original = bytes(source)
  const doc = await openDocumentBytes("Regiones.qdc", original)
  const invalid = source.replace(child, id)
  await expect(doc.save(new Map([[0, invalid]]))).rejects.toThrow("transferColumns")
  await expect(createDocument("qdc", invalid)).rejects.toThrow("transferColumns")
  const corrected = source.replace("Sur", "Área sur")
  const saved = await read(await doc.save(new Map([[0, corrected]])))
  const copy = await openDocumentBytes("Copia.qdc", saved)
  expect(copy.blocks[0].text).toBe(corrected)
  expect(doc.blocks[0].text).toBe(source)
  expect(new TextDecoder().decode(original)).toBe(source)
})

it("opens a broken prefixed REFI codebook for repair and keeps extension data and missing optional IDs", async () => {
  const xml = '<q:CodeBook xmlns:q="urn:QDA-XML:codebook:1.0" xmlns:ext="urn:test">\r\n' +
    '<q:Codes><q:Code name="Región" guid="' + parent + '"/><q:Code name="Sur" guid="' + parent + '"/>\r\n' +
    '<q:Code name="Legado" ext:guid="abc"/><ext:Code guid="' + parent + '"/></q:Codes></q:CodeBook>\r\n'
  const original = bytes("\ufeff" + xml)
  const doc = await openDocumentBytes("Origen.qdc", original)
  const next = doc.blocks[0].text.replace("Sur", "Sur austral")
  await expect(doc.save(new Map([[0, next]]))).rejects.toThrow("transferColumns")
  const fixed = next.replace('austral" guid="' + parent, 'austral" guid="' + child.toUpperCase())
  const copy = await read(await doc.save(new Map([[0, fixed]])))
  expect(new Uint8Array(copy)).toEqual(new Uint8Array(bytes("\ufeff" + fixed.replace(/\n/g, "\r\n"))))
  expect(new Uint8Array(original)).toEqual(new Uint8Array(bytes("\ufeff" + xml)))
})

it("preserves legacy codebooks without identifiers and does not impose QDC rules on generic XML", async () => {
  const legacy = '<CodeBook><Codes><Code name="Norte" /><Code name="Sur" /></Codes></CodeBook>'
  const doc = await openDocumentBytes("Sin IDs.qdc", bytes(legacy))
  const text = legacy.replace("Norte", "Noroeste")
  expect(new TextDecoder().decode(await read(await doc.save(new Map([[0, text]]))))).toBe(text)
  const other = source.replace(child, parent)
  expect(new TextDecoder().decode(await read(await createDocument("xml", other)))).toBe(other)
})

import { DeletedTextRun, Document, InsertedTextRun, Packer, Paragraph, TextRun } from "docx"

// Two equal replacement pairs in one paragraph. Only the positions and ids
// distinguish them. Neither fixture nor inspection relies on the editor.
export async function wordWithRepeats() {
  const stamp = { author: "Equipo de prueba", date: "2025-04-01T12:00:00Z" }
  const pair = (id: number) => [
    new DeletedTextRun({ ...stamp, id, text: "10", italics: true }),
    new InsertedTextRun({ ...stamp, id: id + 1, text: "20", bold: true }),
  ]
  return Packer.toBuffer(new Document({ sections: [{ children: [
    new Paragraph({ children: [
      new TextRun("Venta Norte "), ...pair(7), new TextRun(" y venta Sur "), ...pair(9), new TextRun(" unidades."),
    ] }),
    new Paragraph("Control sin cambios."),
  ] }] }))
}

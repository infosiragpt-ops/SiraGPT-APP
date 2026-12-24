import { AlignmentType, Document, Header, Packer, Paragraph, Table, TableCell, TableRow, TextRun } from "docx"

/** Repeated data in the two tables must not redirect the user's selection. */
export async function wordRowsFixture() {
  function table() {
    return new Table({ columnWidths: [2600, 2500, 3600], rows: [
      ["Área", "Código", "Observación"], ["Sur", "001", "Original"],
    ].map((row, i) => new TableRow({
      ...(i === 0 ? { tableHeader: true } : {}),
      children: row.map((text, j) => new TableCell({
        shading: { fill: i === 0 ? "D1E5F5" : j === 1 ? "F2FAFF" : "FFFFFF" },
        children: [new Paragraph({
          alignment: j === 1 ? AlignmentType.RIGHT : AlignmentType.LEFT,
          children: [new TextRun({ text, bold: i === 0, italics: j === 1, color: "123855" })],
        })],
      })),
    })) })
  }
  return Uint8Array.from(await Packer.toBuffer(new Document({
    creator: "QA",
    sections: [{
      headers: { default: new Header({ children: [new Paragraph("Ventas de prueba")] }) },
      children: [new Paragraph("Primer grupo"), table(), new Paragraph("Segundo grupo"), table(), new Paragraph("Anexo")],
    }],
  }))).buffer
}

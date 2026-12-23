import { PDFDocument, PDFHexString, PDFName, StandardFonts } from "pdf-lib"

export const cities = ["Lima", "Cusco", "Tacna", "Arequipa"]
export const regions = ["Norte", "Centro", "Sur", "Este", "Oeste", "Costa", "Sierra", "Sección A", "Sección B", "Sección C", "Selva", "Valle"]

export async function choiceFixture() {
  const doc = await PDFDocument.create()
  const page = doc.addPage([595, 842])
  const form = doc.getForm()
  const helvetica = await doc.embedFont(StandardFonts.Helvetica)
  const title = (text: string, y: number) => page.drawText(text, { size: 13, x: 60, y, font: helvetica })
  title("Ficha de inscripción", 790)
  const city = form.createDropdown("Ciudad")
  title("Ciudad", 740)
  city.acroField.setOptions(cities.map((label, index) => ({
    display: PDFHexString.fromText(label), value: PDFHexString.fromText("PE-" + index),
  })))
  city.addToPage(page, { x: 60, y: 691, width: 240, height: 32, font: helvetica })
  city.enableRequired()
  city.select(cities[0])
  city.updateAppearances(helvetica)
  city.acroField.dict.set(PDFName.of("V"), PDFHexString.fromText("PE-0"))

  const schedule = form.createRadioGroup("Horario")
  title("Horario", 645)
  for (const [i, option] of ["Mañana", "Tarde", "Noche"].entries()) {
    const y = 604 - 38 * i
    schedule.addOptionToPage(option, page, { x: 62, y, width: 20, height: 20 })
    page.drawText(option, { size: 12, x: 96, y: y + 6, font: helvetica })
  }
  schedule.select("Mañana")
  schedule.enableRequired()

  const region = form.createOptionList("Zonas")
  title("Zonas", 480)
  region.setOptions(regions)
  region.enableMultiselect()
  region.addToPage(page, { x: 60, y: 185, width: 240, height: 275, font: helvetica })
  region.setFontSize(12)
  region.select(["Norte", "Sur"])

  const locked = form.createDropdown("Control interno")
  title("Control interno", 135)
  locked.setOptions(["Solo lectura", "Otro"])
  locked.select("Solo lectura")
  locked.addToPage(page, { x: 60, y: 85, width: 240, height: 32, font: helvetica })
  locked.enableReadOnly()

  form.updateFieldAppearances(helvetica)
  return doc
}

export async function choiceBytes() {
  const doc = await choiceFixture()
  return new Uint8Array(await doc.save({ updateFieldAppearances: false })).buffer
}

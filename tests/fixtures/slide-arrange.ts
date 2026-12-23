import JSZip from "jszip"
import Presentation from "pptxgenjs"

export const firstSlide = "ppt/slides/slide1.xml"
export const nextSlide = "ppt/slides/slide2.xml"

/** Different sizes and gaps. Two equal labels have distinct native IDs.
 * A decoration at left makes left alignment unsafe for the middle box. */
export async function arrangementDeck(decoration = true) {
  const deck = new Presentation()
  deck.layout = "LAYOUT_WIDE"
  deck.author = "QA"
  const slide = deck.addSlide()
  slide.addText("Balance", { x: .6, y: .5, w: 1.6, h: .6, margin: 0, fontSize: 16, bold: true, hyperlink: { slide: 2 } })
  slide.addText("Balance", { x: 3.1, y: 2.2, w: 2, h: .8, margin: 0, fontSize: 16, color: "275FA4" })
  slide.addText("Cierre", { x: 7, y: 5.7, w: 1.9, h: .7, margin: 0, fontSize: 16 })
  slide.addText("Referencia", { x: 9.8, y: 2.2, w: 1.8, h: .8, margin: 0, fontSize: 16 })
  if (decoration) slide.addShape(deck.ShapeType.rect, { x: .6, y: 2.2, w: 1.2, h: .7, fill: { color: "DCE7FA" } })
  slide.addNotes("Nota de control")
  deck.addSlide().addText("Destino", { x: .6, y: .5, w: 2, h: .6 })
  const zip = await JSZip.loadAsync(await deck.write({ outputType: "arraybuffer" }) as ArrayBuffer)
  const original = await zip.file(nextSlide)!.async("string")
  const timing = [
    '<p:timing><p:tnLst><p:par><p:cTn id="1" dur="indefinite" nodeType="tmRoot"><p:childTnLst>',
    '<p:animEffect transition="in" filter="fade"><p:cBhvr><p:cTn id="2" dur="500" fill="hold">',
    '<p:stCondLst><p:cond delay="0"/></p:stCondLst></p:cTn><p:tgtEl><p:spTgt spid="2"/></p:tgtEl>',
    '</p:cBhvr></p:animEffect></p:childTnLst></p:cTn></p:par></p:tnLst></p:timing>',
  ].join("")
  zip.file(nextSlide, original.replace("</p:sld>", timing + "</p:sld>"))
  return zip.generateAsync({ type: "arraybuffer" })
}

import JSZip from "jszip"

// Independently constructed ChartML. Shared by DOM tests and browser QA.
// No generated XML or runtime dependencies from the document editor.
const xl = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
const draw = "http://schemas.openxmlformats.org/drawingml/2006/main"
const xdr = "http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing"
const chart = "http://schemas.openxmlformats.org/drawingml/2006/chart"
const rid = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
const prefix = "'D''Angelo &amp; Sur'!"
const data = [
  ["Mes", "Ingresos", "Gastos"],
  ["Enero", 200, 50],
  ["Febrero", 310, 70],
  ["Marzo", 180, 65],
]

function relationships(rows: string[][]) {
  return '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    rows.map(([id, type, target]) => '<Relationship Id="' + id + '" Type="' + rid + '/' + type + '" Target="' + target + '"/>').join("") +
    '</Relationships>'
}

function cache(ref: string, values: (string | number)[], numeric = false) {
  const kind = numeric ? "num" : "str"
  return '<c:' + kind + 'Ref><c:f>' + prefix + ref + '</c:f><c:' + kind + 'Cache>' +
    (numeric ? '<c:formatCode>#,##0.00</c:formatCode>' : '') +
    '<c:ptCount val="' + values.length + '"/>' +
    values.map((v, i) => '<c:pt idx="' + i + '"><c:v>' + v + '</c:v></c:pt>').join("") +
    '</c:' + kind + 'Cache></c:' + kind + 'Ref>'
}

function graph(line: boolean) {
  const categories = cache("$B$3:$B$5", data.slice(1).map(row => row[0]))
  const series = ["C", "D"].map((column, i) => {
    const label = cache("$" + column + "$2", [data[0][i + 1]])
    const values = cache("$" + column + "$3:$" + column + "$5", data.slice(1).map(row => row[i + 1]), true)
    const color = '<a:solidFill><a:srgbClr val="' + (i ? "95CCCC" : "ED5656") + '"/></a:solidFill>'
    return '<c:ser><c:idx val="' + i + '"/><c:order val="' + i + '"/><c:tx>' + label + '</c:tx>' +
      '<c:spPr>' + (line ? '<a:ln w="34925">' + color + '</a:ln>' : color) + '</c:spPr>' +
      '<c:cat>' + categories + '</c:cat><c:val>' + values + '</c:val></c:ser>'
  }).join("")
  const plot = line ? "lineChart" : "barChart"
  return '<c:chartSpace xmlns:c="' + chart + '" xmlns:a="' + draw + '"><c:style val="11"/><c:chart>' +
    '<c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>Ingresos y costes</a:t></a:r></a:p></c:rich></c:tx></c:title>' +
    '<c:plotArea><c:' + plot + '>' + (line ? '<c:grouping val="standard"/>' : '<c:barDir val="col"/><c:grouping val="clustered"/>') +
    series + '<c:dLbls><c:showVal val="1"/></c:dLbls><c:axId val="31"/><c:axId val="42"/></c:' + plot + '>' +
    '<c:catAx><c:axId val="31"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:axPos val="b"/><c:crossAx val="42"/></c:catAx>' +
    '<c:valAx><c:axId val="42"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:axPos val="l"/><c:crossAx val="31"/></c:valAx>' +
    '</c:plotArea><c:legend><c:legendPos val="r"/></c:legend><c:plotVisOnly val="1"/></c:chart></c:chartSpace>'
}

function anchor(id: number, row: number) {
  const point = (col: number, n: number) => '<xdr:col>' + col + '</xdr:col><xdr:colOff>0</xdr:colOff>' +
    '<xdr:row>' + n + '</xdr:row><xdr:rowOff>0</xdr:rowOff>'
  return '<xdr:twoCellAnchor><xdr:from>' + point(1, row) + '</xdr:from><xdr:to>' + point(9, row + 15) + '</xdr:to>' +
    '<xdr:graphicFrame><xdr:nvGraphicFramePr><xdr:cNvPr id="' + id + '" name="Gráfico ' + id + '"/>' +
    '<xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm>' +
    '<a:graphic><a:graphicData uri="' + chart + '"><c:chart r:id="chart' + id + '"/></a:graphicData></a:graphic>' +
    '</xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor>'
}

export async function nativeChartWorkbook(): Promise<Uint8Array> {
  const zip = new JSZip()
  const put = (path: string, xml: string) => zip.file(path, xml, { createFolders: false })
  const types = [
    ["workbook.xml", "spreadsheetml.sheet.main"], ["drawings/drawing1.xml", "drawing"],
    ...[1, 2].flatMap(i => [["worksheets/sheet" + i + ".xml", "spreadsheetml.worksheet"], ["charts/chart" + i + ".xml", "drawingml.chart"]]),
  ]
  put("[Content_Types].xml", '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' + types.map(([part, type]) =>
      '<Override PartName="/xl/' + part + '" ContentType="application/vnd.openxmlformats-officedocument.' + type + '+xml"/>').join("") + '</Types>')
  put("_rels/.rels", relationships([["rId1", "officeDocument", "xl/workbook.xml"]]))
  put("xl/workbook.xml", '<workbook xmlns="' + xl + '" xmlns:r="' + rid + '"><sheets>' +
    '<sheet name="D\'Angelo &amp; Sur" sheetId="1" r:id="data"/><sheet name="Panel" sheetId="2" r:id="panel"/></sheets></workbook>')
  put("xl/_rels/workbook.xml.rels", relationships([["data", "worksheet", "worksheets/sheet1.xml"], ["panel", "worksheet", "worksheets/sheet2.xml"]]))
  const rows = data.map((row, i) => '<row r="' + (i + 2) + '">' + row.map((v, col) => {
    const ref = "BCD"[col] + (i + 2)
    return '<c r="' + ref + '"' + (typeof v === "number" ? '><v>' + v + '</v>' : ' t="inlineStr"><is><t>' + v + '</t></is>') + '</c>'
  }).join("") + '</row>').join("")
  put("xl/worksheets/sheet1.xml", '<worksheet xmlns="' + xl + '"><sheetData>' + rows + '</sheetData></worksheet>')
  put("xl/worksheets/sheet2.xml", '<worksheet xmlns="' + xl + '" xmlns:r="' + rid + '"><sheetData/><drawing r:id="plot"/></worksheet>')
  put("xl/worksheets/_rels/sheet2.xml.rels", relationships([["plot", "drawing", "../drawings/drawing1.xml"]]))
  put("xl/drawings/drawing1.xml", '<xdr:wsDr xmlns:xdr="' + xdr + '" xmlns:c="' + chart + '" xmlns:a="' + draw + '" xmlns:r="' + rid + '">' +
    anchor(1, 1) + anchor(2, 18) + '</xdr:wsDr>')
  put("xl/drawings/_rels/drawing1.xml.rels", relationships([["chart1", "chart", "../charts/chart1.xml"], ["chart2", "chart", "/xl/charts/chart2.xml"]]))
  put("xl/charts/chart1.xml", graph(false))
  put("xl/charts/chart2.xml", graph(true))
  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE" })
}

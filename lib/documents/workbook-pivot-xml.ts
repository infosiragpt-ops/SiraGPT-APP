import { MAX_BLOCKS, requireValue } from "./model"
import { REL, RID, XL, type PackageData } from "./xml-package"
import { pivotRows, type PivotData, type PivotSpec } from "./workbook-pivot-data"

// Only one worksheet-based pivot is created, in an archive that has no
// existing cache, slicer or pivot parts. Never overwrite an existing part.
export const TABLE = "xl/pivotTables/pivotTable1.xml"
export const CACHE = "xl/pivotCache/pivotCacheDefinition1.xml"
export const RECORDS = "xl/pivotCache/pivotCacheRecords1.xml"
export const relsOf = (part: string) => part.replace(/\/([^/]+)$/, "/_rels/$1.rels")
export const pivotTypes = new Map([
  [TABLE, "pivotTable"], [CACHE, "pivotCacheDefinition"], [RECORDS, "pivotCacheRecords"],
])

const escape = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;").replaceAll('"', "&quot;")

function relations(kind: string, target: string) {
  return '<Relationships xmlns="' + REL + '"><Relationship Id="rId1" Type="' + RID + '/' + kind +
    '" Target="' + target + '"/></Relationships>'
}

function cache(data: PivotData) {
  const rows = data.values.slice(1)
  const records = rows.map(() => "")
  const fields = data.source.columns.map(({ kind, name }, x) => {
    const tags = new Map<string, number>()
    let min = rows[0][x], max = min, integer = true
    for (const [i, row] of rows.entries()) {
      const text = row[x]
      if (kind === "text") {
        if (!tags.has(text)) tags.set(text, tags.size)
        records[i] += '<x v="' + tags.get(text) + '"/>'
      } else {
        if (Number(text) < Number(min)) min = text
        if (Number(text) > Number(max)) max = text
        integer &&= Number.isInteger(Number(text))
        records[i] += '<n v="' + text + '"/>'
      }
    }
    const items = kind === "text"
      ? '<sharedItems count="' + tags.size + '">' + [...tags.keys()].map(v => '<s v="' + escape(v) + '"/>').join("") + '</sharedItems>'
      : '<sharedItems containsSemiMixedTypes="0" containsString="0" containsNumber="1" containsInteger="' + Number(integer) +
        '" minValue="' + min + '" maxValue="' + max + '"/>'
    return '<cacheField name="' + escape(name) + '">' + items + '</cacheField>'
  })
  const definition = '<pivotCacheDefinition xmlns="' + XL + '" xmlns:r="' + RID + '" r:id="rId1" recordCount="' + rows.length +
    '" saveData="1" refreshOnLoad="1" enableRefresh="1" missingItemsLimit="0" createdVersion="6" refreshedVersion="6" minRefreshableVersion="3">' +
    '<cacheSource type="worksheet"><worksheetSource ref="' + data.range + '" sheet="' + escape(data.sheet) + '"/></cacheSource>' +
    '<cacheFields count="' + fields.length + '">' + fields.join("") + '</cacheFields></pivotCacheDefinition>'
  const contents = '<pivotCacheRecords xmlns="' + XL + '" count="' + rows.length + '">' +
    records.map(row => '<r>' + row + '</r>').join("") + '</pivotCacheRecords>'
  return { definition, contents }
}

function table(data: PivotData, spec: PivotSpec, rows: string[][], ref: string, tableName: string) {
  const keys = rows.slice(1, -1)
  const fields = data.source.columns.map((_, x) => {
    if (x !== spec.group) return '<pivotField showAll="0"' + (x === spec.value ? ' dataField="1"' : '') + '/>'
    // Both the cache indices and the rows follow first appearance. No locale
    // collation assumptions or value-based field re-numbering are needed.
    return '<pivotField axis="axisRow" showAll="0" sortType="manual" compact="0" outline="0">' +
      '<items count="' + (keys.length + 1) + '">' + keys.map((_, i) => '<item x="' + i + '"/>').join("") +
      '<item t="default"/></items></pivotField>'
  })
  return '<pivotTableDefinition xmlns="' + XL + '" name="' + escape(tableName) + '" cacheId="1" dataCaption="Values" grandTotalCaption="' +
    escape(spec.totalLabel) + '" rowHeaderCaption="' + escape(rows[0][0]) + '" enableDrill="1" updatedVersion="6" createdVersion="6" ' +
    'minRefreshableVersion="3" compact="0" compactData="0" outline="0" outlineData="0" preserveFormatting="1">' +
    '<location ref="' + ref + '" firstHeaderRow="1" firstDataRow="1" firstDataCol="1"/>' +
    '<pivotFields count="' + fields.length + '">' + fields.join("") + '</pivotFields>' +
    '<rowFields count="1"><field x="' + spec.group + '"/></rowFields>' +
    '<rowItems count="' + (keys.length + 1) + '">' + keys.map((_, i) => '<i><x v="' + i + '"/></i>').join("") +
    '<i t="grand"><x/></i></rowItems><colItems count="1"><i><x/></i></colItems>' +
    '<dataFields count="1"><dataField name="' + escape(spec.caption) + '" fld="' + spec.value + '" subtotal="' +
    spec.operation + '" baseField="0" baseItem="0"/></dataFields>' +
    '<pivotTableStyleInfo name="PivotStyleLight16" showRowHeaders="1" showColHeaders="1" showRowStripes="1" showColStripes="0"/>' +
    '</pivotTableDefinition>'
}

function report(rows: string[][], ref: string) {
  const columns = [0, 1].map(x => {
    const width = Math.min(50, Math.max(15, ...rows.map(row => row[x].length + 5)))
    return '<col min="' + (x + 1) + '" max="' + (x + 1) + '" width="' + width + '" customWidth="1"/>'
  })
  const cells = rows.map((row, i) => '<row r="' + (i + 1) + '">' + row.map((value, x) => {
    const c = '<c r="' + (x ? "B" : "A") + (i + 1) + '"'
    return !i || !x ? c + ' t="inlineStr"><is><t>' + escape(value) + '</t></is></c>' : c + '><v>' + value + '</v></c>'
  }).join("") + '</row>')
  return '<worksheet xmlns="' + XL + '"><dimension ref="' + ref + '"/><cols>' + columns.join("") +
    '</cols><sheetData>' + cells.join("") + '</sheetData></worksheet>'
}

export function pivotParts(data: PivotData, spec: PivotSpec, path: string, tableName: string, start: number) {
  const rows = pivotRows(data, spec)
  requireValue(start + rows.length * 2 <= MAX_BLOCKS, "limit")
  const ref = "A1:B" + rows.length
  const { definition, contents } = cache(data)
  return new Map([
    [path, report(rows, ref)],
    [relsOf(path), relations("pivotTable", "../pivotTables/pivotTable1.xml")],
    [TABLE, table(data, spec, rows, ref, tableName)],
    [relsOf(TABLE), relations("pivotCacheDefinition", "../pivotCache/pivotCacheDefinition1.xml")],
    [CACHE, definition],
    [relsOf(CACHE), relations("pivotCacheRecords", "pivotCacheRecords1.xml")],
    [RECORDS, contents],
  ])
}

export function putParts(pkg: PackageData, parts: Map<string, string>) {
  for (const [path, xml] of parts) {
    requireValue(!pkg.changed.has(path), "protected")
    pkg.zip.file(path, xml, { createFolders: false, compression: "DEFLATE" })
  }
}

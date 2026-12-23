import {
  checkChanges, DocumentProblem, MAX_SOURCE_BYTES, mime, requireValue,
  type BlockKind, type EditableCopy, type WordNote, type SheetArea,
} from "./model"
import { all, attribute, DRAW, first, hasAncestor, openPackage, orderedParts, PPT, setRuns, WORD, type PackageData } from "./xml-package"
import { sha256 } from "./checksum"
import { checkSheetText, planSheetRows, verifyAreas, wordRowValues, type RowPlan } from "./sheet-rows"
import { reconcileRows } from "./sheet-rows-xml"
import type { SlideCanvas } from "./slide-item"
import { frameReader, insertionTree, plainSlideLayout, slideRestrictions, slideSize, verifyFrame, writeFrames } from "./slide-frame"
import { registerSlides, applyOrder, verifyOrder, validateOrder, positionsOf, locationOf } from "./slide-order"
import { annotatedLabel, bookmarkParagraphs, fieldParagraphs, openContents, writeContents } from "./word-contents"
import { contentsLines } from "./word-outline"
import { readWordLayout, verifyWordLayout, writeWordLayout } from "./word-layout"
import { snapshotTables } from "./word-table"
import { tableBoundaries, insertWordTables, verifyWordTables } from "./word-table-xml"
import { snapshotWordImages, wordImageAreas } from "./word-image"
import { insertWordImages, verifyWordImages } from "./word-image-xml"
import { emptyWordCell, excludedWordCells, wordCellPositions } from "./word-cells"
import { wordVisibility } from "./word-visibility"
import { bindWordRows, readWordAreas, verifyWordRows } from "./word-rows-xml"
import { footnotesFor, verifyFootnotes, writeFootnotes } from "./word-footnotes"
import { needsNoteRange, readNoteRanges, type NoteRanges } from "./word-note-ranges"
import { snapshotFootnotes } from "./footnote-draft"
import { inspectComments, writeComments, verifyComments } from "./word-comments"
import { controlledParagraph, inlineWordControls, paragraphPlan, simpleBody, splitParagraph } from "./word-paragraphs"
import { applyWordReview, trackableParagraph, verifyPendingChanges } from "./word-revisions"
import { reviewedText, revisionText, snapshotWordReview, verifyRevision } from "./review-text"
import { validateComments } from "./comments"
import { validateMarks } from "./marks"
import { supportsEmphasis, applyEmphasis, verifyEmphasis } from "./office-marks"
import { validateFormulaChanges } from "./formula-range"
import { loadWorkbook } from "./workbook"
import { snapshotConditions } from "./workbook-condition"
import { readConditions, verifyConditions, writeConditions } from "./workbook-condition-xml"
import { snapshotLists, type ListSheet } from "./workbook-list"
import { verifyLists, writeLists } from "./workbook-list-xml"
import { snapshotNumbers, validateDateEdits } from "./workbook-numbers"
import { readNumberSheets, verifyNumbers, writeNumbers } from "./workbook-numbers-xml"
import { readSheetViews, snapshotViews, verifySheetViews, writeSheetViews } from "./workbook-view-xml"
import { validateCellInput } from "./cell-input"
import { canAppendWorksheet } from "./workbook-tabs"
import { chartData } from "./chart"
import { presentationCharts } from "./slide-chart"
import { hasSlidePictures } from "./slide-picture"
import { hasWordPictures } from "./word-picture"
import { appendChart, refreshCharts, verifyChart } from "./workbook-chart"
import { inspectWorkbookPivot, refreshWorkbookPivot, verifyWorkbookPivot } from "./workbook-pivot"
import { applyPresenters, presenterValues, verifyPresenters } from "./presenter"
import { powerPointNotes } from "./powerpoint-notes"
import { emptySlideCell, slideCellPositions } from "./slide-cells"
import { loadOdf } from "./opendocument"

async function loadWord(pkg: PackageData, areas: Map<string, SheetArea>, ranges: NoteRanges) {
  let tracking = false
  if (pkg.zip.file("word/settings.xml")) {
    const settings = await pkg.xml("word/settings.xml")
    for (const lock of all(settings, WORD, "documentProtection")) {
      requireValue(!/^(1|true|on)$/i.test(attribute(lock, WORD, "enforcement")), "protected")
    }
    // Tracking is distinct from enforced editing restrictions. Keep the
    // setting intact and require redlines for every supported text edit.
    tracking = all(settings, WORD, "trackRevisions").some(el => !/^(0|false|off)$/i.test(attribute(el, WORD, "val")))
  }
  const layout = await readWordLayout(pkg)
  const visibleText = await wordVisibility(pkg)
  let contents: ReturnType<typeof openContents>
  const files = ["word/document.xml", ...pkg.names.filter(n => /^word\/(?:header|footer)\d+\.xml$/.test(n)).sort()]
  for (const path of files) {
    const doc = await pkg.xml(path)
    requireValue(doc.documentElement.namespaceURI === WORD)
    const kind: BlockKind = path === "word/document.xml" ? "paragraph" : path.includes("header") ? "header" : "footer"
    if (kind === "paragraph") contents = openContents(doc, layout.describe, tracking)
    const lockedFields = fieldParagraphs(doc)
    const bookmarks = bookmarkParagraphs(doc, ranges.markers)
    const excluded = excludedWordCells(doc)
    const annotations = kind === "paragraph" ? await inspectComments(pkg, doc, visibleText) : null
    const footnotes = kind === "paragraph" ? await footnotesFor(pkg, doc, visibleText, ranges) : null
    const table = kind === "paragraph" ? wordCellPositions(doc) : null
    const boundaries = table && !tracking ? tableBoundaries(doc) : null
    const imageAreas = boundaries ? wordImageAreas(doc) : null
    const part = path.match(/(\d+)\.xml$/)?.[1]
    for (const [i, p] of all(doc, WORD, "p").entries()) {
      const texts = all(p, WORD, "t")
      if (lockedFields.has(p) || excluded(p)) {
        if (texts.length) pkg.skip()
        continue
      }
      const location = (part ? part + " · " : "") + (i + 1)
      const cell = table?.get(p)
      const visible = visibleText(p, texts)
      if (visible !== undefined) {
        pkg.skip()
        if (visible && !hasAncestor(p, WORD, ["sdt", "ins", "del", "moveFrom", "moveTo"])) {
          pkg.add(path, { kind, location, cell, text: visible, protectedText: true, styleable: false },
            () => { throw new DocumentProblem("protected") }, undefined, p)
        }
        continue
      }
      const marked = bookmarks.has(p)
      const details = annotations?.(p, texts)
      const tracked = !marked && kind === "paragraph" && !details?.protectedText ? trackableParagraph(p, !!cell) : null
      if (tracked?.revision?.length) {
        const revision = tracked.revision
        const text = revisionText(revision, "accept")
        pkg.add(path, { kind, location, cell, text, revision, revisionIds: tracked.revisionIds, protectedText: true },
          () => { throw new DocumentProblem("protected") }, undefined, p)
        continue
      }
      const empty = !marked && cell && !texts.length && !tracking && !details?.protectedText ? emptyWordCell(p) : undefined
      if (empty) texts.push(empty.text)
      if (!texts.length) continue
      // Whole-paragraph replacement cannot safely span inline controls, fields,
      // tracked changes or a second nested paragraph inside a text box.
      if (hasAncestor(p, WORD, ["sdt", "ins", "del", "moveFrom", "moveTo"])
        || ["p", "br", "cr", "fldChar", "instrText", "fldSimple", "ins", "del", "delText", "moveFrom", "moveTo", "sdt", "sym", "object"].some(name => first(p, WORD, name))) {
        pkg.skip()
        continue
      }
      const controls = inlineWordControls(p)
      if (controls.length) {
        const group = !tracking && !details?.protectedText && !first(p, WORD, "footnoteReference") &&
          !first(p, WORD, "endnoteReference") && controlledParagraph(p, controls, texts)
        if (!group) pkg.skip()
        else pkg.add(path, { kind, location, cell, text: group.text, fixedTabs: group.fixedTabs, splitParagraphs: false,
          protectedText: marked }, group.replace, undefined, p)
        continue
      }
      const parts = texts.map(t => t.textContent ?? "")
      const text = parts.join("")
      const inline = !marked && !tracking && supportsEmphasis(texts)
      const refs = footnotes?.(p, text, inline && !cell && !details?.protectedText)
      const locked = refs?.lockedFootnotes
      const styleable = inline && !locked
      const splitParagraphs = !!tracked && styleable && !details?.protectedText && !refs?.originalFootnotes && simpleBody(p)
      let wordParagraph = kind === "paragraph" && !cell ? layout.describe(p, !!tracked && !tracking && !details?.protectedText) : undefined
      if (!marked && wordParagraph?.level && !tracking && !locked && !wordParagraph.editable &&
          (refs?.originalFootnotes?.length || details?.originalComments?.length) &&
          layout.describe(p, true)?.editable && annotatedLabel(p, ranges.markers)) {
        wordParagraph = { ...wordParagraph, annotatedLabel: true }
      }
      const tableAnchor = wordParagraph?.editable && boundaries?.has(p) || undefined
      const wordImageArea = tableAnchor && simpleBody(p) && !marked && !locked ? imageAreas?.get(p) : undefined
      pkg.add(path, { kind, location, cell, text, wordParagraph, tableAnchor, wordImageArea, styleable, ...details, ...refs, tracking, splitParagraphs,
        nativeRuns: styleable && parts.length > 1 && !details?.protectedText ? parts : undefined,
        canSuggest: !!tracked && !locked && !refs?.originalFootnotes,
        protectedText: marked || locked || details?.protectedText || (tracking && !tracked),
        commentable: styleable && !refs?.originalFootnotes && details?.commentable }, (value, _formula, reviewed) => {
        requireValue(!/[\r\t]/.test(value) && (splitParagraphs || !value.includes("\n")), "invalidValue")
        empty?.insert()
        setRuns(texts, value, reviewed)
      }, texts, p)
    }
    if (boundaries) await readWordAreas(pkg, doc, boundaries, areas)
  }
  return contents
}

async function loadPresentation(pkg: PackageData, canvases: Map<number, SlideCanvas>) {
  const doc = await pkg.xml("ppt/presentation.xml")
  requireValue(!first(doc, PPT, "modifyVerifier"), "protected")
  const refs = []
  const list = first(doc, PPT, "sldIdLst")
  const dimensions = slideSize(doc)
  const parts = await orderedParts(pkg, "ppt/presentation.xml")
  const notes = await powerPointNotes(pkg, parts)
  const charts = await presentationCharts(pkg)
  const plainLayout = plainSlideLayout(pkg)
  for (const { path, index, element } of parts) {
    refs.push({ id: path, node: element, first: pkg.targets.length, part: "ppt/presentation.xml" })
    const slide = await pkg.xml(path)
    requireValue(slide.documentElement.localName === "sld" && slide.documentElement.namespaceURI === PPT)
    if (/^(?:0|false)$/i.test(slide.documentElement.getAttribute("show") || "")) { pkg.skip(); continue }
    if (dimensions && insertionTree(slide)) canvases.set(index, { ...dimensions })
    const frame = frameReader(slide, path, dimensions, await plainLayout(path))
    const restriction = slideRestrictions(slide)
    const cells = slideCellPositions(slide, DRAW)
    for (const [i, p] of all(slide, DRAW, "p").entries()) {
      const texts = all(p, DRAW, "t")
      const empty = !texts.length && cells.has(p) ? emptySlideCell(p) : undefined
      if (empty) texts.push(empty.text)
      if (!texts.length) continue
      const access = restriction(p)
      if (access === "hidden" || first(p, DRAW, "fld") || first(p, DRAW, "br")) { pkg.skip(); continue }
      const parts = texts.map(t => t.textContent ?? "")
      const text = parts.join("")
      const location = (index + 1) + " · " + (cells.get(p) ?? (i + 1))
      const protectedText = access === "locked"
      const styleable = !protectedText && supportsEmphasis(texts)
      pkg.add(path, { kind: "slide", location, text, frame: frame?.(p, pkg.targets.length), styleable, protectedText,
        nativeRuns: styleable && parts.length > 1 ? parts : undefined }, (value, _formula, reviewed) => {
        requireValue(!protectedText, "protected")
        requireValue(!/[\r\n]/.test(value), "invalidValue")
        empty?.insert()
        setRuns(texts, value, reviewed)
      }, texts, p)
    }
    await charts.bind(slide, path, index, restriction)
    await notes.register(path, refs[index].first)
  }
  notes.finish()
  // Keep custom shows, sections and nonstandard lists read-only as to order.
  if (list && list.parentElement === doc.documentElement && list.children.length === parts.length &&
    parts.every(({ element }) => element.parentElement === list) &&
    !first(doc, "*", "sectionLst") && !first(doc, PPT, "custShowLst")) registerSlides(pkg, refs, true)
  return { saveCharts: charts.finish(), notes }
}

async function inspect(format: string, bytes: ArrayBuffer, plan?: RowPlan) {
  const pkg = await openPackage(bytes, format === "pptx" ? "presentation" : undefined)
  const odf = ["odt", "odp", "ods"].includes(format)
  if (!odf) {
    const content = await pkg.xml("[Content_Types].xml")
    const expected = { docx: "word/document.xml", xlsx: "xl/workbook.xml", pptx: "ppt/presentation.xml" }[format]
    requireValue(expected && all(content, "*", "Override").some(part =>
      part.getAttribute("PartName") === "/" + expected &&
      /^application\/vnd\.openxmlformats-officedocument\.(wordprocessingml\.document|presentationml\.presentation|spreadsheetml\.sheet)\.main\+xml$/.test(part.getAttribute("ContentType") || "")
    ), "unsupported")
  }
  const areas = new Map<string, SheetArea>()
  const conditions = format === "xlsx" ? await readConditions(pkg) : undefined
  const listSheets = format === "xlsx" ? new Map<string, ListSheet>() : undefined
  const canvases = new Map<number, SlideCanvas>()
  let worksheetCount: number | undefined
  let presentation: Awaited<ReturnType<typeof loadPresentation>> | undefined
  let contents: ReturnType<typeof openContents>
  const noteRanges = format === "docx" ? readNoteRanges(await pkg.xml("word/document.xml")) : undefined
  if (noteRanges) contents = await loadWord(pkg, areas, noteRanges)
  else if (format === "pptx") presentation = await loadPresentation(pkg, canvases)
  else if (format === "xlsx") worksheetCount = await loadWorkbook(pkg, areas, plan, conditions, listSheets)
  else if (odf) worksheetCount = await loadOdf(pkg, format)
  else throw new DocumentProblem("unsupported")
  const pivot = format === "xlsx" ? await inspectWorkbookPivot(pkg) : undefined
  const numberSheets = conditions ? await readNumberSheets(pkg, conditions) : undefined
  const sheetViews = format === "xlsx" ? await readSheetViews(pkg) : undefined
  const canPick = format === "docx" ? hasWordPictures : format === "pptx" ? hasSlidePictures : undefined
  const picturesOnly = !pkg.targets.length && canPick && await canPick(pkg)
  requireValue(pkg.targets.length > 0 || picturesOnly, pkg.skipped ? "protected" : "noContent")
  return Object.assign(pkg, { worksheetCount, areas, conditions, listSheets, sheetViews, numberSheets, presentation, canvases, contents, noteRanges, canPick, picturesOnly, pivot })
}

export async function editOffice(format: string, input: ArrayBuffer): Promise<EditableCopy> {
  requireValue(input.byteLength <= MAX_SOURCE_BYTES, "limit")
  const original = input.slice(0)
  // Only keep plain data in the UI. Never share parsed mutable XML across
  // exports, otherwise two saves (or a failed batch edit) could share changes.
  const { contents, blocks: originalBlocks, skipped, slides, speakerNotes, unreviewedNotes, worksheetCount, areas, conditions, listSheets, sheetViews, numberSheets, canvases, canAppend, pictures, pivot } = await inspect(format, original).then(async pkg => ({
    pictures: pkg.picturesOnly || (pkg.canPick && await pkg.canPick(pkg)),
    canAppend: format === "xlsx" && await canAppendWorksheet(pkg, pkg.pivot),
    pivot: pkg.pivot && Object.freeze({ sheet: pkg.pivot.spec.sheet, range: pkg.pivot.spec.range, name: pkg.pivot.spec.name }),
    contents: pkg.contents, canvases: pkg.canvases, areas: pkg.areas, conditions: pkg.conditions, listSheets: pkg.listSheets, sheetViews: pkg.sheetViews, numberSheets: pkg.numberSheets, blocks: pkg.targets.map(t => t.block), skipped: pkg.skipped, worksheetCount: pkg.worksheetCount,
    speakerNotes: presenterValues(pkg), unreviewedNotes: pkg.notes.unreviewed,
    slides: pkg.slideRefs.length ? pkg.slideRefs.map(s => s.first) : undefined,
  }))
  const copy: EditableCopy = {
    sourceDigest: () => sha256(original),
    format, wordContents: contents && { current: contents.current && { ...contents.current } },
    blocks: originalBlocks, skipped, slides, speakerNotes, unreviewedNotes, worksheetCount,
    workbookBytes: canAppend ? () => original.slice(0) : undefined,
    canAddPivot: canAppend && !pivot,
    pivot,
    presentationBytes: pictures && format === "pptx" ? () => original.slice(0) : undefined,
    wordPictureBytes: pictures && format === "docx" ? () => original.slice(0) : undefined,
    wordTemplateBytes: format === "docx" && originalBlocks.length ? () => original.slice(0) : undefined,
    sheetAreas: areas.size ? new Map(Array.from(areas, ([sheet, area]) => [sheet, { ...area }])) : undefined,
    conditions, listSheets, sheetViews, numberSheets,
    async save(overlay, design) {
      if (design?.slideDeck) requireValue(format === "pptx" && design.slideDeck === copy, "invalidSlides")
      if (design?.sheetRows?.length) requireValue(format === "xlsx" || format === "docx", "unsupported")
      const rows = planSheetRows(originalBlocks, areas, design?.sheetRows)
      const changes = new Map(overlay)
      const wordRows = format === "docx" && rows.plan.size ? wordRowValues(rows.blocks, originalBlocks.length, changes) : null
      const blocks = wordRows ? originalBlocks : rows.blocks
      const plan: RowPlan = wordRows ? new Map() : rows.plan
      const runValues = new Map<number, readonly string[]>()
      for (const [i, parts] of design?.runValues ?? []) {
        const original = blocks[i]?.nativeRuns
        requireValue(original && Array.isArray(parts) && parts.length === original.length &&
          parts.every(value => typeof value === "string") && parts.join("") === changes.get(i), "verify")
        runValues.set(i, parts.slice())
      }
      if (plan.size) for (const [index, value] of changes) {
        if (blocks[index]?.addedCell && blocks[index].kind === "cell") checkSheetText(value)
      }
      const marks = new Map(Array.from(design?.marks ?? [], ([i, list]) => [i, list.map(m => ({ ...m }))]))
      const comments = new Map(Array.from(design?.comments ?? [], ([i, list]) => [i, list.map(note => ({ ...note }))]))
      if (design?.footnotes?.size) requireValue(format === "docx", "unsupported")
      const footnotes = snapshotFootnotes(blocks, changes, design?.footnotes)
      for (const i of footnotes.keys()) requireValue(!comments.has(i), "footnoteAnchor")
      const formulaCells = new Set(design?.formulaCells)
      const rules = snapshotConditions(format, design?.conditions)
      const lists = snapshotLists(format, design?.lists)
      const views = snapshotViews(format, design?.viewEdits)
      const numbers = snapshotNumbers(format, design?.numberFormats)
      const chart = design?.chart && { ...design.chart }
      requireValue(!chart || format === "xlsx", "unsupported")
      const speakerChanges = new Map(design?.speakerNotes)
      if (speakerChanges.size) requireValue(format === "pptx" || format === "odp", "unsupported")
      const actions = snapshotWordReview(blocks, design?.wordReview)
      const wordLayout = new Map(Array.from(design?.wordLayout ?? [], ([i, spec]) => [i, { ...spec }]))
      if (wordLayout.size) requireValue(format === "docx", "unsupported")
      if (design?.wordTables?.size) requireValue(format === "docx", "unsupported")
      const tables = snapshotTables(blocks, design?.wordTables)
      if (design?.wordImages?.size) requireValue(format === "docx", "unsupported")
      const images = snapshotWordImages(blocks, design?.wordImages)
      const indexChanged = design?.wordContents !== undefined
      if (indexChanged) requireValue(format === "docx" && contents, "protected")
      const requested = indexChanged ? design!.wordContents : contents?.current
      const index = requested == null ? null : { ...requested }
      const lines = index ? contentsLines(index, blocks, changes, wordLayout, actions) : []
      const boxes = new Map(Array.from(design?.slideBoxes ?? [], ([i, box]) => [i, { ...box }]))
      if (boxes.size) requireValue(format === "pptx", "unsupported")
      const sequence = design?.slideOrder && [...design.slideOrder]
      if (sequence) validateOrder(slides?.length ?? 0, sequence)
      const order = sequence?.some((id, i) => id !== i) ? sequence : undefined
      const styled = indexChanged || numbers.size || views.length || lists.length || rules.length || marks.size || order || comments.size || footnotes.size || actions.size || chart || speakerChanges.size || wordLayout.size || tables.size || images.size || boxes.size || plan.size || wordRows
      if (!changes.size && !styled && design?.slideDeck && !formulaCells.size) return new Blob([original], { type: mime(format) })
      if (changes.size || !styled) checkChanges(blocks, changes)
      for (const index of changes.keys()) {
        requireValue(!blocks[index].protectedText, "protected")
        if (blocks[index].tracking) {
          requireValue(!actions.has(index) || actions.get(index) === "suggest", "protected")
          actions.set(index, "suggest")
        }
      }
      for (const i of actions.keys()) {
        requireValue(!images.has(i), "unsupported")
        requireValue(format === "docx" && !marks.has(i) && !comments.has(i) && !footnotes.has(i) && !wordLayout.has(i) && !tables.has(i), "unsupported")
      }
      if (comments.size) {
        requireValue(format === "docx", "unsupported")
        validateComments(blocks, changes, comments)
      }
      if (format === "xlsx") validateFormulaChanges(blocks, changes, formulaCells)
      else requireValue(!formulaCells.size, "unsupported")
      let count = 0
      for (const [i, list] of marks) {
        requireValue(Number.isInteger(i) && blocks[i]?.styleable, "unsupported")
        requireValue((count += list.length) <= 1000, "limit")
        validateMarks(changes.get(i) ?? blocks[i].text, list, format === "docx")
      }
      const layout = format === "docx" ? paragraphPlan(blocks, changes, marks, comments, actions) : null
      const pkg = await inspect(format, original, plan)
      if (pkg.numberSheets) validateDateEdits(pkg.numberSheets, blocks, changes, formulaCells)
      if (plan.size) {
        verifyAreas(plan, areas, pkg.areas)
        reconcileRows(pkg, blocks)
      }
      const append = wordRows ? await bindWordRows(pkg, pkg.areas, wordRows) : undefined
      const insertions = tables.size ? await insertWordTables(pkg, tables, layout?.splits) : undefined
      if (boxes.size) writeFrames(pkg, boxes)
      const budget = { remaining: 4_000_000 }
      const proof = actions.size ? await applyWordReview(pkg, actions, changes, budget) : null
      const paragraphs = new Map<Element, readonly WordNote[]>()
      for (const i of new Set([...changes.keys(), ...marks.keys(), ...comments.keys(), ...footnotes.keys()])) {
        if (actions.has(i)) continue
        const target = pkg.targets[i]
        const value = changes.get(i) ?? blocks[i].text
        if (format === "xlsx") {
          requireValue(!target.block.protectedText, "protected")
          if (target.block.inputRule?.choices) validateCellInput(value, target.block.inputRule)
        }
        if (value !== blocks[i].text || marks.has(i)) target.replace(value, formulaCells.has(i), runValues.get(i))
        const list = marks.get(i)
        const notes = comments.get(i)
        const citations = footnotes.get(i)
        if (list || notes || citations) applyEmphasis(target.runs!, list ?? [], budget,
          citations?.flatMap(item => needsNoteRange(item, value, pkg.noteRanges!) ? [item.start, item.end] : [item.end])
            ?? notes?.flatMap(note => [note.start, note.end]))
        const lines = layout?.splits.get(i)
        if (lines) splitParagraph(target.paragraph!, lines, budget, paragraphs)
        else if (notes) paragraphs.set(target.paragraph!, notes)
      }
      // A split keeps the original properties on its first line only.
      const styles = wordLayout.size ? await writeWordLayout(pkg, wordLayout) : undefined
      if (paragraphs.size) await writeComments(pkg, paragraphs)
      if (footnotes.size) await writeFootnotes(pkg, footnotes, pkg.noteRanges!)
      const imagePlan = images.size ? await insertWordImages(pkg, images, layout?.splits) : undefined
      if (contents?.current || indexChanged) await writeContents(pkg, index, lines)
      if (order) await pkg.presentation?.notes.reorder(order)
      if (speakerChanges.size) await applyPresenters(pkg, speakerChanges)
      if (order) {
        applyOrder(pkg, order)
        if (format === "pptx" && design?.slideDeck) await (await import("./slide-duplicate")).refreshSlideOrder(pkg, order)
      }
      const report = pkg.pivot && await refreshWorkbookPivot(pkg, pkg.pivot, changes, formulaCells)
      const refreshed = format === "xlsx" && changes.size ? await refreshCharts(pkg, changes, formulaCells) : []
      const graph = chart && await appendChart(pkg, chartData(pkg.targets.map(t => t.block), changes, formulaCells, chart))
      const formatted = numbers.size ? await writeNumbers(pkg, pkg.numberSheets!, numbers, blocks, changes,
        formulaCells, pkg.conditions!, rules) : undefined
      const colors = rules.length ? await writeConditions(pkg, pkg.conditions!, blocks, changes, formulaCells, rules) : undefined
      if (lists.length) await writeLists(pkg, pkg.listSheets!, changes, lists)
      const viewed = views.length ? await writeSheetViews(pkg, views, changes, formulaCells, plan) : undefined
      await pkg.presentation?.saveCharts?.()
      const appended = append?.()
      const data = await pkg.build(format.startsWith("od"))
      requireValue(data.byteLength <= MAX_SOURCE_BYTES, "limit")
      // Reopen the output with all the same limits. Verify unchanged targets,
      // too: an unintended global replacement must fail before download.
      const checked = await inspect(format, data)
      if (appended) await verifyWordRows(checked, appended)
      if (imagePlan) await verifyWordImages(checked, imagePlan)
      if (contents?.current || indexChanged) {
        const saved = checked.contents?.current
        requireValue(checked.contents && (index ? saved?.title === index.title && saved?.depth === index.depth : saved === null), "verify")
        const rows = checked.contents.rows ?? []
        requireValue(rows.length === lines.length &&
          rows.every(({ text, level }, i) => text === lines[i].text && level === lines[i].level), "verify")
      }
      if (plan.size) {
        verifyAreas(plan, areas, checked.areas)
        reconcileRows(checked, blocks)
      }
      if (graph) await verifyChart(checked, graph)
      if (colors) verifyConditions(checked.conditions!, colors)
      if (viewed) verifySheetViews(checked.sheetViews!, viewed)
      if (formatted) verifyNumbers(checked.numberSheets!, formatted)
      if (lists.length) verifyLists(checked.listSheets!, lists, checked.targets.map(t => t.block))
      for (const [path, xml] of refreshed) requireValue(await checked.readString(path) === xml, "verify")
      // A category edit can grow or shrink the generated report. Its own
      // rows are verified from the saved source. Subsequent sheets still
      // have to match the original overlay at their unshifted indices.
      if (pkg.pivot) verifyWorkbookPivot(pkg.pivot, checked.pivot)
      const delta = report && checked.pivot ? checked.pivot.end - report.end : 0
      const targets = insertions ? await verifyWordTables(checked, insertions) : checked.targets
      requireValue(targets.length === (layout?.order.length ?? blocks.length + delta) && checked.skipped === skipped, "verify")
      const indices = order && verifyOrder(pkg, checked, order)
      verifyPresenters(pkg, checked, speakerChanges, indices)
      if (pkg.presentation) await pkg.presentation.notes.verify(checked.presentation!.notes)
      const positions = positionsOf(order)
      const verified = new Set<number>()
      for (const [position, { block, runs, paragraph }] of targets.entries()) {
        if (report && checked.pivot && position >= report.start && position < checked.pivot.end) continue
        const mapped = layout?.order[position]
        const i = mapped?.index ?? indices?.[position] ?? (report && position >= report.start ? position - delta : position)
        if (format === "pptx") verifyFrame(blocks[i].frame, block.frame, boxes, indices || undefined)
        const list = mapped?.line?.marks ?? marks.get(i)
        // Markup and new annotations can split text nodes again during export.
        const parts = runValues.get(i)
        if (parts && !list?.length && !comments.has(i) && !footnotes.has(i) && !actions.has(i)) {
          requireValue(runs && runs.length === parts.length &&
            runs.every((node, j) => (node.textContent ?? "") === parts[j]), "verify")
        }
        if (list?.length) verifyEmphasis(runs!, list)
        if (format === "docx") {
          const settings = wordLayout.get(i)
          if (settings && !verified.has(i)) {
            requireValue(paragraph && styles && styles.has(i), "verify")
            verifyWordLayout(paragraph, settings, styles.get(i))
            verified.add(i)
          }
          requireValue(block.fixedTabs === blocks[i].fixedTabs, "verify")
          const address = blocks[i].cell
          requireValue(block.cell?.sheet === address?.sheet && block.cell?.row === address?.row && block.cell?.col === address?.col, "verify")
          verifyFootnotes(block.originalFootnotes, footnotes.get(i) ?? blocks[i].originalFootnotes)
          verifyComments(block.originalComments, mapped?.line?.notes ?? comments.get(i) ?? blocks[i].originalComments)
          verifyRevision(block.revision, actions.has(i) ? proof?.expected.get(i) : blocks[i].revision)
          verifyPendingChanges(paragraph, proof?.pending.get(i))
        }
        const expected = blocks[i].revision ? reviewedText(blocks[i], actions.get(i))
          : mapped?.line?.text ?? changes.get(i) ?? blocks[i].text
        requireValue(block.location === (mapped?.location ?? locationOf(blocks[i], positions)) && block.kind === (formulaCells.has(i) ? "formula" : blocks[i].kind) &&
          block.text === (block.kind === "boolean" ? expected.toUpperCase() : expected), "verify")
      }
      requireValue(verified.size === wordLayout.size, "verify")
      return new Blob([data], { type: mime(format) })
    },
  }
  if (format === "pptx" && slides) {
    copy.slideBytes = original.byteLength + originalBlocks.reduce((sum, block) => sum + block.text.length * 2 + 384, 0)
    if (canvases.size && !unreviewedNotes) {
      copy.slideCanvases = canvases
      copy.editPhoto = async (index, request, boxes) => {
        requireValue(canvases.has(index), "invalidSlides")
        const { x, y, w, h } = request.box
        const item = { ...request, box: { x, y, w, h } }
        const moves = new Map(boxes)
        const { writePhoto, verifyPhoto } = await import("./slide-photo-write")
        const receipt = await writePhoto(original, copy, index, item, moves)
        return verifyPhoto(copy, await editOffice("pptx", receipt.bytes), item, receipt)
      }
      copy.insertShape = async (index, request) => {
        requireValue(canvases.has(index), "invalidSlides")
        const item = { ...request, box: { ...request?.box } }
        const { insertSlideShape, verifyInsertion } = await import("./slide-insert")
        const receipt = await insertSlideShape(original, index, item)
        return verifyInsertion(copy, await editOffice("pptx", receipt.bytes), index, item, receipt)
      }
    }
    if (slides.length < 200 && !unreviewedNotes) copy.copySlide = async index => {
      requireValue(Number.isInteger(index) && slides[index] !== undefined, "invalidSlides")
      const { duplicateSlide, verifyDuplicate } = await import("./slide-duplicate")
      const bytes = await duplicateSlide(original, index)
      return verifyDuplicate(copy, await editOffice("pptx", bytes), index)
    }
    if (slides.length > 1 && !unreviewedNotes) copy.deleteSlide = async index => {
      requireValue(Number.isInteger(index) && slides[index] !== undefined, "invalidSlides")
      const { deleteSlide, verifyDeletion } = await import("./slide-delete")
      const bytes = await deleteSlide(original, index)
      return verifyDeletion(copy, await editOffice("pptx", bytes), index)
    }
  }
  return copy
}

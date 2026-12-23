"use client"

import { useEffect, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent } from "react"
import { useLocale, useTranslations } from "next-intl"
import { ArrowRight, ChevronLeft, ChevronRight, RefreshCw, Sigma, TableProperties } from "lucide-react"
import type { EditableCopy } from "@/lib/documents/model"
import { effectiveText, hasReviewChanges, type Review } from "@/lib/documents/history"
import { StudioTransfer } from "./studio-transfer"
import { StudioSheetRows } from "./studio-sheet-rows"
import { StudioChart } from "./studio-chart"
import { StudioFormula } from "./studio-formula"
import { StudioSheetRange } from "./studio-sheet-range"
import { numberInfo } from "@/lib/documents/workbook-numbers"
import { NumberStatus } from "./studio-sheet-numbers"
import { ViewStatus } from "./studio-sheet-view"
import { useSheetSelection } from "./use-sheet-selection"
import { containsCell, rangeBox, selectionStats } from "@/lib/documents/sheet-range"
import { conditionContains, conditionEffect } from "@/lib/documents/workbook-condition"
import { simpleNumber } from "@/lib/documents/formula-grammar"
import { columnName } from "@/lib/documents/structured-text"
import { indexSheets, neighboringIndex, numericStats, pasteSheet, reference, selectAddress } from "@/lib/documents/sheet"

const pageSize = 28
const columnLimit = 12
const pageOffset = (items: number[], current: number, size: number) => Math.floor(items.indexOf(current) / size) * size

export function StudioSheet({ doc, index, review, formulaOpen, setFormulaOpen, onPivot, onRefresh, onSelect, onChange, onError, onEdit }: {
  formulaOpen: boolean
  setFormulaOpen: (open: boolean) => void
  doc: EditableCopy
  index: number
  review: Review
  onPivot?: (sheet: string, range: string) => void
  onRefresh?: () => void
  onSelect: (index: number) => void
  onChange: (state: Review) => void
  onError: (error: unknown) => void
  onEdit: () => void
}) {
  const t = useTranslations("studio")
  const locale = useLocale()
  const numeric = useTranslations("sheetNumber")
  const colors = useTranslations("sheetCondition")
  const menu = useTranslations("sheetList")
  const sheets = useMemo(() => indexSheets(doc.blocks), [doc])
  const [go, setGo] = useState("")
  const available = doc.format === "xlsx" && !doc.blocks[index].protectedText && (doc.blocks[index].formulaTarget || doc.blocks[index].kind === "formula")
  const showFormula = available && formulaOpen
  function toggleFormula() {
    setFormulaOpen(!showFormula)
    onError(null)
    if (showFormula) selected.current?.focus({ preventScroll: true })
  }
  const selected = useRef<HTMLButtonElement>(null)
  const focusRequested = useRef(false)
  const cell = doc.blocks[index].cell!
  const sheet = sheets.get(cell.sheet)!
  const numberSheet = doc.numberSheets?.get(sheet.name)
  const conditions = [...(doc.conditions?.get(sheet.name)?.existing ?? []), ...(review.design.conditions ?? [])]
  const rowStart = pageOffset(sheet.rows, cell.row, pageSize)
  const colStart = pageOffset(sheet.columns, cell.col, columnLimit)
  const rows = sheet.rows.slice(rowStart, rowStart + pageSize)
  const cols = sheet.columns.slice(colStart, colStart + columnLimit)
  // Numeric-looking SAV category labels and headers must never enter scale totals.
  const column = useMemo(() => numericStats(sheet.byColumn.get(cell.col)?.values() ?? [], doc.blocks, review.value,
    !!doc.sav), [doc, sheet, cell.col, review.value])
  const number = useMemo(() => new Intl.NumberFormat(locale, { maximumSignificantDigits: 10 }), [locale])

  useEffect(() => {
    if (focusRequested.current) selected.current?.focus({ preventScroll: true })
    focusRequested.current = false
    const target = selected.current
    const position = { behavior: "instant", block: "nearest", inline: "nearest" } as const
    // On small screens the whole editor scrolls above a fixed footer. Reveal
    // the grid first so its first cell has context even at a height of 640px.
    if (doc.format === "xlsx" && window.matchMedia?.("(max-width: 750px), (max-height: 675px)").matches) {
      target?.closest(".sheet-scroll")?.scrollIntoView?.(position)
    }
    target?.scrollIntoView?.(position)
  }, [doc.format, index])

  function select(next?: number) {
    if (next === undefined) return
    if (next === index) { selected.current?.focus(); return }
    if (showFormula) return
    focusRequested.current = true
    onSelect(next)
  }

  const selection = useSheetSelection(doc, review, index, select, !!showFormula)
  const stats = selection.box ? selectionStats(doc.blocks, sheet, selection.box, review) : column
  function page(direction: number, horizontal = false) {
    const list = horizontal ? sheet.columns : sheet.rows
    const offset = horizontal ? colStart : rowStart
    const next = list[offset + direction * (horizontal ? columnLimit : pageSize)]
    const line = (horizontal ? sheet.byColumn : sheet.byRow).get(next)
    if (line) selection.move(line.get(horizontal ? cell.row : cell.col) ?? line.values().next().value)
  }

  function keys(event: KeyboardEvent<HTMLButtonElement>) {
    const key = event.key
    if (key === "Enter" || key === "F2") { event.preventDefault(); onEdit(); return }
    if (key === "PageDown" || key === "PageUp") {
      event.preventDefault()
      page(key === "PageDown" ? 1 : -1, event.shiftKey)
    }
    if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"].includes(key)) return
    event.preventDefault()
    selection.move(neighboringIndex(sheet, cell, key, event.ctrlKey || event.metaKey), event.shiftKey)
  }

  function paste(event: ClipboardEvent<HTMLButtonElement>, target: number) {
    event.preventDefault()
    event.stopPropagation()
    const text = event.clipboardData.getData("text/plain")
    if (!text) return
    try {
      const result = pasteSheet(doc, sheet, target, review, text)
      if (!result) return
      if (result.count > 1 && !window.confirm(t("pasteConfirm", { count: result.count, range: result.range }))) return
      onChange(result.review)
    } catch (error) { onError(error) }
  }

  const jump = selectAddress(sheet, go)
  return <section className="studio-sheet" data-testid="studio-sheet" data-workbook={doc.format === "xlsx"} data-formula={!!showFormula}>
    <div className="sheet-nav">
      <div className="sheet-location">
        {sheets.size > 1 && <select disabled={showFormula} value={sheet.name} aria-label={t(doc.format === "docx" ? "tableName" : "sheetName")} onChange={event => {
          const target = sheets.get(event.currentTarget.value)!
          setGo("")
          select(target.byRow.get(target.rows[0])?.values().next().value)
        }}>
          {Array.from(sheets.keys(), name => <option key={name} value={name}>{name}</option>)}
        </select>}
        <input type="text" disabled={showFormula} spellCheck={false} autoComplete="off" value={go} maxLength={10}
          placeholder={reference(cell)} aria-label={t("goToCell")} onChange={e => setGo(e.currentTarget.value)}
          onKeyDown={e => {
            if (e.key === "Enter") { e.preventDefault(); if (jump !== undefined) { select(jump); setGo("") } }
          }} />
        <button type="button" disabled={showFormula || jump === undefined} title={t("goToCell")} aria-label={t("goToCell")}
          onClick={() => { select(jump); setGo("") }}><ArrowRight /></button>
      </div>
      <div className="sheet-go">
        {doc.format === "xlsx" && <StudioChart sheet={sheet} sheets={sheets} blocks={doc.blocks}
          review={review} disabled={!!showFormula} onChange={onChange} />}
        {doc.sheetAreas?.has(sheet.name) && <StudioSheetRows doc={doc} sheet={sheet} review={review}
          disabled={!!showFormula || review.design.viewEdits?.some(edit => edit.sheet === sheet.name) === true} onApply={(state, start) => {
            setGo("")
            onChange(state)
            select(start)
          }} />}
        {doc.format === "xlsx" && <StudioSheetRange doc={doc} sheets={sheets} sheet={sheet}
          focusCell={() => selected.current?.focus({ preventScroll: true })}
          review={review} box={selection.box || rangeBox(cell, cell)} disabled={!!showFormula}
          onApply={(state, target) => {
            selection.clear()
            setGo("")
            onChange(state)
            select(target)
          }} />}
        {doc.pivot && hasReviewChanges(review) && <button type="button" className="sheet-chart-trigger"
          disabled={!onRefresh} data-testid="pivot-refresh" aria-label={t("pivotRefresh")} title={t("pivotRefresh")}
          onClick={onRefresh}><RefreshCw /><span>{t("pivotRefresh")}</span></button>}
        {onPivot && <button type="button" className="sheet-chart-trigger" disabled={!!showFormula}
          data-testid="pivot-start" aria-haspopup="dialog" title={t("pivotTitle")} aria-label={t("pivotTitle")}
          onClick={() => {
            const { rows, columns } = sheet
            const first = columnName(columns[0]) + rows[0]
            const last = columnName(columns[columns.length - 1]) + rows[rows.length - 1]
            onPivot(sheet.name, selection.box?.label ?? first + ":" + last)
          }}><TableProperties /><span>{t("pivotTitle")}</span></button>}
        {doc.format !== "sav" && <StudioTransfer source={{
          mode: "sheet", sheet, blocks: doc.blocks, review,
          workbook: doc.format === "xlsx" ? { numbers: numberSheet, conditions } : undefined,
        }} disabled={!!showFormula} />}
        {available && <button type="button" id="studio-formula-toggle" data-testid="open-formula" aria-label={t("formulaTool")}
          title={t("formulaTool")} aria-expanded={!!showFormula} onClick={toggleFormula}><Sigma /></button>}
      </div>
      {sheet.columns.length > columnLimit && (
        <div className="sheet-controls">
          <button type="button" disabled={showFormula || !colStart} aria-label={t("colsBack")} onClick={() => page(-1, true)}><ChevronLeft /></button>
          <span>{columnName(cols[0])}–{columnName(cols[cols.length - 1])}</span>
          <button type="button" disabled={showFormula || colStart + columnLimit >= sheet.columns.length} aria-label={t("colsNext")} onClick={() => page(1, true)}><ChevronRight /></button>
        </div>
      )}
      {sheet.rows.length > pageSize && (
        <div className="sheet-controls">
          <button type="button" disabled={showFormula || !rowStart} aria-label={t("rowsBack")} onClick={() => page(-1)}><ChevronLeft /></button>
          <span>{rows[0]}–{rows[rows.length - 1]}</span>
          <button type="button" disabled={showFormula || rowStart + pageSize >= sheet.rows.length} aria-label={t("rowsNext")} onClick={() => page(1)}><ChevronRight /></button>
        </div>
      )}
    </div>
    {showFormula && <StudioFormula index={index} blocks={doc.blocks} review={review} sheets={sheets}
      onChange={onChange} onClose={toggleFormula} onError={onError} />}
    <div className="sheet-scroll">
      <table role="grid" aria-multiselectable={selection.enabled || undefined} aria-label={sheet.name || t("sheetGrid")} aria-rowcount={sheet.rows.length + 1}
        aria-colcount={sheet.columns.length + 1}>
        <thead><tr aria-rowindex={1}>
          <th aria-colindex={1} scope="col" />
          {cols.map((col, x) => <th key={col} scope="col" aria-colindex={colStart + x + 2} data-selected={cell.col === col}>{columnName(col)}</th>)}
        </tr></thead>
        <tbody>
          {rows.map((row, y) => <tr key={row} aria-rowindex={rowStart + y + 2}>
            <th aria-colindex={1} scope="row" data-selected={cell.row === row}>{row}</th>
            {cols.map((col, x) => {
              const i = sheet.byRow.get(row)?.get(col)
              if (i === undefined) return <td aria-readonly key={col} aria-colindex={colStart + x + 2} className="sheet-missing" />
              const block = doc.blocks[i]
              const active = index === i
              const inside = !!selection.box && containsCell(selection.box, block.cell!)
              const text = effectiveText(block, i, review)
              const id = reference(block.cell!)
              const format = review.design.numberFormats?.get(i)
              const info = numberSheet && block.kind === "number" && !review.design.formulaCells?.has(i)
                ? numberInfo(numberSheet, id, text, format) : undefined
              const display = info?.text ?? text
              const raw = info?.text && info.text !== text ? " · " + numeric("stored") + " " + text : ""
              const rule = conditions.find(item => conditionContains(item, block.cell!))
              const effect = rule && block.kind === "number" && !review.design.formulaCells?.has(i) && simpleNumber(text)
                ? conditionEffect(rule, text) : undefined
              const detail = block.choice ? menu("selected", { n: block.choice.labels.length }) :
                effect && rule ? effect.level !== undefined
                ? colors("scaleApplied", { color: colors(rule.color), n: effect.level })
                : effect.fill ? colors("applied", { color: colors(rule.color) }) : colors("none") : ""
              return <td key={col} aria-readonly={block.protectedText || undefined} aria-selected={inside || active} data-range={inside || undefined} data-current={active || undefined} aria-colindex={colStart + x + 2}>
                <button data-cell={id} data-sheet-index={i}
                  data-list={block.choice ? true : undefined} data-condition={effect?.fill || undefined}
                  style={effect?.fill ? { backgroundColor: effect.fill, color: "#172238" } : undefined}
                  onPointerDown={event => selection.begin(event, i)} onPointerMove={selection.drag}
                  onPointerUp={event => selection.end(event)} onPointerCancel={event => selection.end(event, true)}
                  onLostPointerCapture={event => selection.end(event, true)} disabled={showFormula && !active} type="button" tabIndex={active ? 0 : -1} ref={active ? selected : null}
                  data-changed={!!format || block.addedCell || review.value.has(i) || review.design.wordReview?.has(i) || review.design.comments?.has(i) || review.design.marks.has(i)} data-kind={review.design.formulaCells?.has(i) ? "formula" : block.kind} dir="auto" title={display.slice(0, 512) + raw + (detail ? " · " + detail : "")}
                  aria-label={id + " " + (display.slice(0, 150) || t("empty")) + raw + (detail ? " · " + detail : "")}
                  onClick={event => selection.click(event, i)} onDoubleClick={onEdit} onKeyDown={keys} onPaste={e => paste(e, i)}>
                  {display.slice(0, 100)}
                </button>
              </td>
            })}
          </tr>)}
        </tbody>
      </table>
    </div>
    {doc.format === "xlsx" && <ViewStatus doc={doc} review={review} sheet={sheet} />}
    {numberSheet && doc.blocks[index].kind === "number" && !review.design.formulaCells?.has(index) && !showFormula &&
      <NumberStatus sheet={numberSheet} address={reference(cell)} raw={effectiveText(doc.blocks[index], index, review)}
        choice={review.design.numberFormats?.get(index)} />}
    <div className="sheet-stats" data-testid="sheet-stats">
      {stats && <span data-testid={selection.box ? "range-selected" : undefined}>{t("columnStats", { column: selection.box?.label ?? columnName(cell.col), count: stats.count,
        sum: number.format(stats.sum), mean: number.format(stats.average) })}</span>}
      {selection.box ? <span role="status" data-testid={stats ? undefined : "range-selected"}>{stats ? t("rangeQuick") : t("rangeSelected", {
        range: selection.box.label, count: selection.box.count,
      })}</span> : <span>{t(selection.enabled ? "rangeHint" : "sheetHint")}</span>}
    </div>
  </section>
}

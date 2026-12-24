"use client"

import React from "react"
import { useTranslations } from "next-intl"
import type { Workbook, Worksheet } from "exceljs"
import { cn } from "@/lib/utils"
import { readXlsxPreview, xlsxCellToText } from "@/lib/xlsx-client"
import { SHEET_PAGE_ROWS, spreadsheetCellStyle, spreadsheetCellText, spreadsheetColumnLabel, spreadsheetDimensions, spreadsheetMergeSpans } from "@/lib/spreadsheet-preview-model"
import { ThinkingIndicator } from "@/components/ui/thinking-indicator"

type Preview = {
  buffer: ArrayBuffer
  result: { workbook: Workbook; hasVisualObjects: boolean; pending: boolean } | { error: string }
}

export function SpreadsheetPreview({ buffer, visualPreview }: { buffer: ArrayBuffer; visualPreview?: React.ReactNode }) {
  const [loaded, setLoaded] = React.useState<Preview | null>(null)
  const tooLarge = buffer.byteLength > 25 * 1024 * 1024
  React.useEffect(() => {
    let cancelled = false
    setLoaded(null)
    if (tooLarge) return
    void readXlsxPreview(buffer).then(({ workbook, hasVisualObjects, pending }) => {
      if (!cancelled) setLoaded({ buffer, result: { workbook: workbook as unknown as Workbook, hasVisualObjects, pending } })
    }).catch((err: unknown) => {
      if (!cancelled) setLoaded({ buffer, result: { error: err instanceof Error ? err.message : "No se pudo leer el libro." } })
    })
    return () => { cancelled = true }
  }, [buffer, tooLarge])

  // The parent may supply another attachment before effects have been flushed.
  // Never pair the prior workbook (or its error) with a new visual preview.
  const current = loaded?.buffer === buffer ? loaded.result : null
  if (tooLarge || (current && "error" in current)) {
    return <p role="alert" className="p-6 text-sm text-destructive">
      {current && "error" in current ? current.error : "Este libro supera 25 MB. Descárgalo para abrirlo completo."}
    </p>
  }
  if (!current) return <div role="status" className="flex h-full items-center justify-center gap-2 text-sm"><ThinkingIndicator size="sm" />Leyendo hoja de cálculo…</div>
  if (current.pending) return <PendingWorkbook workbook={current.workbook} />
  const visual = current.hasVisualObjects && (visualPreview ||
    <p role="status" className="p-4 text-sm">La cuadrícula muestra las celdas. Descarga el archivo para ver sus gráficas y objetos completos.</p>)
  return <WorkbookGrid workbook={current.workbook} visualPreview={visual} />
}

function PendingWorkbook({ workbook }: { workbook: Workbook }) {
  const t = useTranslations("studio")
  // A separately rendered chart can still contain the original cached data.
  return <div className="flex h-full min-h-0 flex-col">
    <p role="status" className="px-3 py-2 text-sm">{t("calculationPreview")}</p>
    <div className="min-h-0 flex-1"><WorkbookGrid workbook={workbook} /></div>
  </div>
}

export function WorkbookGrid({ workbook, visualPreview }: { workbook: Workbook; visualPreview?: React.ReactNode }) {
  const sheets = workbook.worksheets.filter(sheet => sheet.state === "visible" || !sheet.state)
  if (!sheets.length) return <p className="p-6 text-sm">El libro no contiene hojas visibles.</p>
  return <VisibleWorkbook sheets={sheets} visualPreview={visualPreview} />
}

type Point = { row: number; column: number }
const start = { row: 1, column: 1 }

type RowProps = {
  sheet: Worksheet
  row: number
  selectedColumn: number
  columns: number[]
  merges: ReturnType<typeof spreadsheetMergeSpans>
  select: (row: number, column: number) => void
}

// Avoid reading thousands of unrelated cells again on each focus change.
const GridRow = React.memo(function GridRow({ sheet, row, selectedColumn, columns, merges, select }: RowProps) {
  const data = sheet.getRow(row)
  return (
    <tr style={{ height: Math.min(300, (data.height || 18) * 4 / 3) }}>
      <th scope="row" className="sticky left-0 z-10 min-w-11 border-b border-r border-zinc-300 bg-zinc-100 px-2 text-right text-xs font-normal dark:border-zinc-700 dark:bg-zinc-800">{row}</th>
      {columns.map(column => {
        const key = row + ":" + column
        if (merges.covered.has(key)) return null
        const value = data.getCell(column)
        const address = spreadsheetColumnLabel(column) + row
        const text = spreadsheetCellText(value)
        const active = column === selectedColumn
        const choose = () => select(row, column)
        return (
          <td key={column} {...merges.spans.get(key)} tabIndex={active ? 0 : -1}
            onFocus={choose} onClick={choose} aria-label={address + ": " + text}
            title={value.formula ? "=" + value.formula : text}
            className={cn("max-w-[600px] scroll-ml-12 scroll-mt-8 border-b border-r border-zinc-200 px-1.5 py-0.5 outline-none dark:border-zinc-700",
              active && "ring-2 ring-inset ring-emerald-600")} style={spreadsheetCellStyle(value)}>
            {text}
          </td>
        )
      })}
    </tr>
  )
})

function VisibleWorkbook({ sheets, visualPreview }: { sheets: Worksheet[]; visualPreview?: React.ReactNode }) {
  const [active, setActive] = React.useState(sheets[0].id)
  const [target, setTarget] = React.useState<Point>(start)
  const table = React.useRef<HTMLTableElement>(null)
  const focusPending = React.useRef(false)
  const panelId = React.useId()
  const sheet = sheets.find(value => value.id === active) ?? sheets[0]
  const { rows, columns, totalColumns } = React.useMemo(() => spreadsheetDimensions(sheet), [sheet])
  const page = Math.floor((target.row - 1) / SHEET_PAGE_ROWS)
  const firstRow = page * SHEET_PAGE_ROWS + 1, lastRow = Math.min(rows, firstRow + SHEET_PAGE_ROWS - 1)
  // ExcelJS serialises the worksheet model to enumerate its merges. Reuse the
  // clipped page while selecting cells, including a continuation on page two.
  const merges = React.useMemo(() => spreadsheetMergeSpans(sheet, firstRow, lastRow, columns), [sheet, firstRow, lastRow, columns])
  const point = merges.covered.get(target.row + ":" + target.column) ?? target
  const selected = spreadsheetColumnLabel(point.column) + point.row
  const rowNumbers = Array.from({ length: lastRow - firstRow + 1 }, (_, i) => firstRow + i)
  const columnNumbers = React.useMemo(() => Array.from({ length: columns }, (_, i) => i + 1), [columns])
  const columnWidth = (c: number) => Math.max(35, Math.min(600, (sheet.getColumn(c).width || 12) * 7 + 5))
  const cell = sheet.getCell(selected)
  const formula = cell.formula ? "=" + cell.formula : xlsxCellToText(cell.value)
  const select = React.useCallback((row: number, column: number) => {
    setTarget(prev => prev.row === row && prev.column === column ? prev : { row, column })
  }, [])

  React.useLayoutEffect(() => {
    if (!focusPending.current) return
    focusPending.current = false
    const cell = table.current?.querySelector<HTMLElement>('td[tabindex="0"]')
    cell?.focus({ preventScroll: true })
    cell?.scrollIntoView?.({ block: "nearest", inline: "nearest" })
  }, [target])

  function navigate(event: React.KeyboardEvent<HTMLTableElement>) {
    if (event.altKey || event.shiftKey || event.nativeEvent.isComposing) return
    let { row, column } = point
    const span = merges.spans.get(row + ":" + column)
    const whole = event.ctrlKey || event.metaKey
    if (whole && event.key !== "Home" && event.key !== "End") return
    switch (event.key) {
      case "ArrowUp": row--; break
      case "ArrowDown": row += span?.rowSpan ?? 1; break
      case "ArrowLeft": column--; break
      case "ArrowRight": column += span?.colSpan ?? 1; break
      case "PageUp": row -= SHEET_PAGE_ROWS; break
      case "PageDown": row += SHEET_PAGE_ROWS; break
      case "Home": column = 1; if (whole) row = 1; break
      case "End": column = columns; if (whole) row = rows; break
      default: return
    }
    event.preventDefault()
    event.stopPropagation()
    focusPending.current = true
    setTarget({ row: Math.min(rows, Math.max(1, row)), column: Math.min(columns, Math.max(1, column)) })
  }

  function activate(id: number) {
    setActive(id)
    setTarget(start)
  }

  function switchSheet(event: React.KeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    let next: number
    switch (event.key) {
      case "ArrowRight": next = (index + 1) % sheets.length; break
      case "ArrowLeft": next = (index + sheets.length - 1) % sheets.length; break
      case "Home": next = 0; break
      case "End": next = sheets.length - 1; break
      default: return
    }
    event.preventDefault()
    event.stopPropagation()
    activate(sheets[next].id)
    event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus()
  }
  return (
    <div data-testid="spreadsheet-preview" className="flex h-full min-h-0 flex-col bg-white text-zinc-900 dark:bg-zinc-900 dark:text-zinc-100">
      <div className="flex h-10 shrink-0 items-center gap-3 border-b border-zinc-200 px-3 text-xs dark:border-zinc-700" aria-label="Contenido de la celda">
        <span className="w-14 shrink-0 text-center font-semibold tabular-nums">{selected}</span><span aria-hidden="true" className="border-l pl-3 italic text-zinc-400">fx</span><span className="truncate" title={formula}>{formula}</span>
      </div>
      {totalColumns > columns && <p role="status" className="px-3 py-1 text-xs">Se muestran {columns} de {totalColumns} columnas. El archivo descargable contiene el libro completo.</p>}
      <div className="min-h-0 flex-1 overflow-auto" id={panelId} role="tabpanel" aria-labelledby={panelId + "-" + sheet.id} key={`${sheet.id}:${page}`}>
        <table ref={table} onKeyDown={navigate} aria-label={`Hoja ${sheet.name}`} className="border-separate border-spacing-0 text-[13px]" style={{ width: 44 + columnNumbers.reduce((sum, c) => sum + columnWidth(c), 0), tableLayout: "fixed", fontVariantNumeric: "tabular-nums" }}>
          <colgroup><col style={{ width: 44 }} />{columnNumbers.map((c) => <col key={c} style={{ width: columnWidth(c) }} />)}</colgroup>
          <thead className="sticky top-0 z-20"><tr><th className="sticky left-0 z-30 h-7 border-b border-r border-zinc-300 bg-zinc-100 text-xs dark:border-zinc-700 dark:bg-zinc-800" aria-label="Filas" />{columnNumbers.map((c) => <th key={c} className="h-7 border-b border-r border-zinc-300 bg-zinc-100 px-2 text-center text-xs font-normal dark:border-zinc-700 dark:bg-zinc-800">{spreadsheetColumnLabel(c)}</th>)}</tr></thead>
          <tbody>
            {rowNumbers.map(row => (
              <GridRow key={row} sheet={sheet} row={row} columns={columnNumbers} merges={merges}
                selectedColumn={point.row === row ? point.column : 0} select={select} />
            ))}
          </tbody>
        </table>
        {visualPreview && <section aria-label="Gráficas y objetos del libro" className="border-t border-zinc-200 dark:border-zinc-700">{visualPreview}</section>}
      </div>
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-zinc-200 bg-zinc-50 px-2 py-1.5 text-xs dark:border-zinc-700 dark:bg-zinc-950">
        <div role="tablist" aria-label="Hojas del libro" className="flex max-w-full gap-1 overflow-x-auto">
          {sheets.map((value, index) => (
            <button type="button" key={value.id} role="tab" id={panelId + "-" + value.id} aria-controls={panelId}
              aria-selected={value.id === sheet.id} tabIndex={value.id === sheet.id ? 0 : -1}
              onClick={() => activate(value.id)} onKeyDown={event => switchSheet(event, index)}
              className={cn("whitespace-nowrap border-b-2 px-3 py-2 font-medium", value.id === sheet.id
                ? "border-emerald-600 bg-white text-emerald-700 dark:bg-zinc-800 dark:text-emerald-400"
                : "border-transparent text-zinc-500")}>
              {value.name}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2 tabular-nums">
          <span>{rows} filas · {totalColumns} columnas</span>
          {rows > SHEET_PAGE_ROWS && <>
            <button type="button" disabled={page === 0} onClick={() => select(firstRow - SHEET_PAGE_ROWS, 1)}
              className="rounded border px-2 py-1 disabled:opacity-40" aria-label="Filas anteriores">‹</button>
            <span>{firstRow}–{lastRow}</span>
            <button type="button" disabled={lastRow >= rows} onClick={() => select(lastRow + 1, 1)}
              className="rounded border px-2 py-1 disabled:opacity-40" aria-label="Filas siguientes">›</button>
          </>}
        </div>
      </div>
    </div>
  )
}

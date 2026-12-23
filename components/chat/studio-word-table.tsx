"use client"

import { memo, useCallback, useId, useLayoutEffect, useReducer, useRef, useState, type KeyboardEvent } from "react"
import { useTranslations } from "next-intl"
import { AlignCenter, AlignLeft, AlignRight, ClipboardPaste, Redo2, Table2, Trash2, Undo2, X } from "lucide-react"
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import type { TextBlock, WordTable } from "@/lib/documents/model"
import { columnName } from "@/lib/documents/structured-text"
import { effectiveText, type Review } from "@/lib/documents/history"
import {
  CELL_ALIGN, changeTable, MAX_TABLE_CELLS, MAX_TABLE_COLUMNS, MAX_TABLE_ROWS,
  pasteTable, TABLE_THEMES,
} from "@/lib/documents/word-table"
import { draftTable, editTable, tableError, type Point, type Shape } from "@/lib/documents/word-table-draft"
import "./studio-word-table.css"

type Props = {
  index: number
  blocks: readonly TextBlock[]
  review: Review
  onChange: (state: Review) => void
}
const id = ({ row, col }: Point) => columnName(col + 1) + (row + 1)
const icons = { left: AlignLeft, center: AlignCenter, right: AlignRight }
const sides = { left: "wordLeft", center: "wordCenter", right: "wordRight" } as const
const themes = { navy: "tableNavy", forest: "tableForest", paper: "tablePaper" } as const

// Stable unchanged rows avoid repainting a large table for every keystroke.
type RowProps = {
  values: readonly string[]
  row: number
  align: WordTable["align"]
  onCell: (at: Point, text: string, paste: boolean) => void
  focus: (at: Point) => void
  move: (at: Point) => void
}

const Row = memo(function Row({ row, values, align, onCell, focus, move }: RowProps) {
  return <tr>
    <th scope="row">{row + 1}</th>
    {values.map((text, col) => {
      const at = { row, col }
      const key = id(at)
      return <td key={key}><input aria-label={key} dir="auto" value={text} data-at={key} style={{ textAlign: align[col] }}
        onFocus={() => focus(at)} onChange={e => onCell(at, e.target.value, false)}
        onPaste={e => {
          const pasted = e.clipboardData.getData("text/plain")
          // Plain text uses the input selection and the normal size check.
          // Never silently replace an entire cell on an oversized paste.
          if (!/[\r\n\t]/.test(pasted)) return
          e.preventDefault()
          onCell(at, pasted, true)
        }}
        onKeyDown={e => {
          if (e.nativeEvent.isComposing) return
          const vertical = e.key === "Enter" || e.key === "ArrowDown" || e.key === "ArrowUp"
          const horizontal = e.altKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")
          if (!vertical && !horizontal) return
          e.preventDefault()
          move(vertical ? { col, row: row + (e.key === "ArrowUp" || e.key === "Enter" && e.shiftKey ? -1 : 1) }
            : { row, col: col + (e.key === "ArrowLeft" ? -1 : 1) })
        }} /></td>
    })}
  </tr>
})

export function StudioWordTable({ index, blocks, review, onChange }: Props) {
  const t = useTranslations("studio")
  const [open, setOpen] = useState(false)
  if (!blocks[index].tableAnchor || review.design.wordReview?.has(index)) return null
  const existing = review.design.wordTables?.get(index)
  return <Dialog open={open} onOpenChange={setOpen}>
    <DialogTrigger asChild><button type="button" data-testid="word-table-toggle"
      className="word-table-toggle" data-added={!!existing} title={t(existing ? "tableModify" : "tableInsert")}>
      <Table2 />{existing ? t("tableSize", { h: existing.rows.length, w: existing.align.length }) : t("tableAdd")}
    </button></DialogTrigger>
    {open && <TableEditor existing={existing} after={effectiveText(blocks[index], index, review)}
      close={() => setOpen(false)}
      apply={table => onChange(changeTable(review, blocks, index, table))} />}
  </Dialog>
}

function TableEditor({ existing, after, apply, close }: {
  existing?: WordTable
  after: string
  apply: (table: WordTable | null) => void
  close: () => void
}) {
  const t = useTranslations("studio")
  const description = useId()
  const [{ table, at, undo, redo, target, error }, send] = useReducer(editTable, existing, draftTable)
  const [importText, setImport] = useState<string | null>(null)
  const [problem, setProblem] = useState("")
  const body = useRef<HTMLTableSectionElement>(null)
  const importing = importText !== null
  const h = table.rows.length, w = table.align.length
  const dirty = !!undo.length || !!importText
  const focus = useCallback((at: Point) => send({ type: "focus", at }), [])
  const move = useCallback((at: Point) => send({ type: "move", at }), [])
  const onCell = useCallback((at: Point, text: string, paste: boolean) => {
    setProblem("")
    send({ type: "text", at, text, paste, when: Date.now() })
  }, [])
  useLayoutEffect(() => {
    if (!target || importing) return
    body.current?.querySelector<HTMLInputElement>('[data-at="' + id(target) + '"]')?.focus()
  }, [target, importing])

  function cancel() {
    if (!dirty || window.confirm(t("tableDiscard"))) close()
  }
  function save(value: WordTable | null) {
    try {
      apply(value)
      close()
    } catch (error) { setProblem(tableError(error)) }
  }
  function accept() {
    if (importText === null) { save(table); return }
    if (!importText.trim()) return
    try {
      send({ type: "import", table: pasteTable(table, importText) })
      setImport(null)
      setProblem("")
    } catch (error) { setProblem(tableError(error)) }
  }
  function keys(e: KeyboardEvent) {
    e.stopPropagation()
    if (!(e.ctrlKey || e.metaKey) || e.nativeEvent.isComposing) return
    const key = e.key.toLowerCase()
    if (key === "s") { e.preventDefault(); accept() }
    else if (!importing && (key === "z" || key === "y")) {
      e.preventDefault()
      setProblem("")
      send({ type: key === "y" || e.shiftKey ? "redo" : "undo" })
    }
  }
  function shape(axis: "row" | "col") {
    const row = axis === "row", n = row ? h : w
    const name = row ? t("tableRow", { n: at.row + 1 }) : t("tableCol", { n: columnName(at.col + 1) })
    return <select aria-label={name} data-testid={"table-" + axis} value="" onChange={e => {
      setProblem("")
      send({ type: axis, shape: e.target.value as Shape })
    }}>
      <option value="" disabled>{name}</option>
      <option value="insert" disabled={n >= (row ? MAX_TABLE_ROWS : MAX_TABLE_COLUMNS) ||
        h * w + (row ? w : h) > MAX_TABLE_CELLS}>{t(row ? "tableInsertRow" : "tableInsertCol")}</option>
      <option value="before" disabled={at[axis] === 0}>{t(row ? "tableUp" : "tableLeft")}</option>
      <option value="after" disabled={at[axis] === n - 1}>{t(row ? "tableDown" : "tableRight")}</option>
      <option value="remove" disabled={n === 1}>{t(row ? "tableRemoveRow" : "tableRemoveCol")}</option>
    </select>
  }

  const message = problem || (!importing && error)
  const back = () => { setProblem(""); setImport(null) }
  return <DialogContent className="studio-shell studio-table-editor" overlayClassName="table-dimmer" showCloseButton={false}
      onEscapeKeyDown={event => { event.preventDefault(); if (importing) back(); else cancel() }}
      onKeyDown={keys} aria-describedby={description} data-testid="word-table-editor"
      onOpenAutoFocus={e => { e.preventDefault(); body.current?.querySelector("input")?.focus() }}
      onInteractOutside={e => e.preventDefault()} onDrop={e => { e.stopPropagation(); e.preventDefault() }}>
      <header>
        <DialogTitle><Table2 />{t(importing ? "tableImport" : existing ? "tableModify" : "tableInsert")}</DialogTitle>
        {!importing && <>
          <button type="button" aria-label={t("undo")} title={t("undo")} disabled={!undo.length}
            onClick={() => { setProblem(""); send({ type: "undo" }) }}><Undo2 /></button>
          <button type="button" aria-label={t("redo")} title={t("redo")} disabled={!redo.length}
            onClick={() => { setProblem(""); send({ type: "redo" }) }}><Redo2 /></button>
        </>}
        <button type="button" aria-label={t("close")} title={t("close")} onClick={importing ? back : cancel}><X /></button>
      </header>
      <p id={description} className="table-context" dir="auto" title={after.slice(0, 240)}>
        {t("tableAfter", { text: after.trim().slice(0, 160) || t("empty") })}
      </p>
      {importing ? <label className="table-import">
        <span>{t("tableInputHint")}</span>
        <textarea data-testid="table-source" autoFocus spellCheck={false} dir="auto" value={importText}
          placeholder={t("tableExample")} onChange={e => { setProblem(""); setImport(e.target.value) }} />
      </label> : <>
        <div className="table-controls">
          <div className="table-style">
            <select data-testid="table-theme" aria-label={t("tableTheme")} value={table.theme}
              onChange={e => send({ type: "style", patch: { theme: e.target.value as WordTable["theme"] } })}>
              {TABLE_THEMES.map(theme => <option key={theme} value={theme}>{t(themes[theme])}</option>)}
            </select>
            <label><input type="checkbox" data-testid="table-header" checked={table.header}
              onChange={e => send({ type: "style", patch: { header: e.target.checked } })} />{t("tableHeading")}</label>
            <button type="button" data-testid="table-import" title={t("tableImport")} aria-label={t("tableImport")}
              onClick={() => { setImport(""); setProblem("") }}><ClipboardPaste /><span>{t("tableImport")}</span></button>
          </div>
          <div className="table-axis">
            {shape("row")}{shape("col")}
            <div role="group" aria-label={t("tableAlignment", { n: columnName(at.col + 1) })}>
              {CELL_ALIGN.map(side => {
                const Icon = icons[side]
                return <button type="button" key={side} aria-pressed={table.align[at.col] === side}
                  aria-label={t(sides[side])} title={t(sides[side])} data-testid={"table-align-" + side} onClick={() => {
                    const align = [...table.align]
                    align[at.col] = side
                    send({ type: "style", patch: { align } })
                  }}><Icon /></button>
              })}
            </div>
          </div>
        </div>
        <div className="table-scroll" data-testid="table-grid">
          <table data-theme={table.theme} data-header={table.header} aria-label={t("tableSize", { h, w })}
            style={{ minWidth: "calc(2.4rem + " + w + " * clamp(5.35rem, 25vw, 7.5rem))" }}>
            <thead><tr><th aria-label={t("tableActive")}>{id(at)}</th>
              {table.align.map((_, c) => <th scope="col" key={c} data-active={c === at.col}>{columnName(c + 1)}</th>)}
            </tr></thead>
            <tbody ref={body}>
              {table.rows.map((row, r) => <Row row={r} key={r} values={row} align={table.align}
                focus={focus} move={move} onCell={onCell} />)}
            </tbody>
          </table>
        </div>
        <div className="table-info">
          <span>{t("tableSize", { h, w })}</span><span>{t("tableHint")}</span>
        </div>
      </>}
      {message && <div role="alert" className="studio-error">{t(message)}</div>}
      <footer>
        {existing && !importing && <button type="button" className="table-remove" data-testid="table-remove" title={t("tableRemove")}
          aria-label={t("tableRemove")} onClick={() => { if (window.confirm(t("tableRemoveAsk"))) save(null) }}><Trash2 /></button>}
        <button type="button" onClick={importing ? back : cancel}>{t("tableCancel")}</button>
        <button type="button" className="studio-primary" data-testid="table-accept" onClick={accept}
          disabled={importing && !importText.trim()}>{t(importing ? "tableLoad" : existing ? "tableApply" : "tableInsert")}</button>
      </footer>
    </DialogContent>
}

"use client"

import { useRef, useState } from "react"
import { useLocale, useTranslations } from "next-intl"
import { ArrowLeft, ArrowRight, ArrowUp01, CaseSensitive, Check, ChevronLeft, ChevronRight, ClipboardPaste, Grid2X2, ListOrdered, Percent, Sigma, PaintBucket, Palette, ListChecks, Filter, Hash, X } from "lucide-react"
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import type { Review } from "@/lib/documents/history"
import { DocumentProblem, type EditableCopy } from "@/lib/documents/model"
import { selectAddress, type Sheet } from "@/lib/documents/sheet"
import { locateRange, planRange, RangeProblem, type RangeBox } from "@/lib/documents/sheet-range"
import { ConditionProblem, planCondition, twoBounds, type ConditionDraft } from "@/lib/documents/workbook-condition"
import { ConditionFields, ConditionPreview } from "./studio-sheet-condition"
import { ListProblem, planList } from "@/lib/documents/workbook-list"
import { ListFields, ListPreview } from "./studio-sheet-list"
import { currentView, planView, ViewProblem, viewSuggestion, type ViewDraft } from "@/lib/documents/workbook-view"
import { NumberProblem, planNumbers, type NumberChoice } from "@/lib/documents/workbook-numbers"
import { NumberFields, NumberPreview } from "./studio-sheet-numbers"
import { ViewFields, ViewPreview } from "./studio-sheet-view"
import { canPreview, RangeFields, rangeDrafts } from "./studio-range-fields"
import { RangeSort } from "./studio-range-sort"
import "./studio-sheet-range.css"

const icons = { fill: PaintBucket, paste: ClipboardPaste, series: ArrowUp01, math: Percent, text: CaseSensitive, formula: Sigma, sort: ListOrdered, condition: Palette, list: ListChecks, number: Hash, view: Filter }
type Mode = keyof typeof icons
const modes = Object.keys(icons) as Mode[]
const pageSize = 8

type Props = {
  doc: EditableCopy
  sheets: ReadonlyMap<string, Sheet>
  sheet: Sheet
  box: RangeBox
  review: Review
  disabled: boolean
  focusCell: () => void
  onApply: (review: Review, focus: number) => void
}
type Result = ReturnType<typeof planRange> | ReturnType<typeof planCondition> | ReturnType<typeof planList> | ReturnType<typeof planView> | ReturnType<typeof planNumbers>
type Preview = { result: Result; state: Review; doc: EditableCopy }

export function StudioSheetRange(props: Props) {
  const t = useTranslations("studio")
  const [open, setOpen] = useState(false)
  return <Dialog open={open} onOpenChange={setOpen}>
    <DialogTrigger asChild>
      <button type="button" data-testid="open-range" className="sheet-chart-trigger sira-range-open" disabled={props.disabled}
        data-multiple={props.box.count > 1} title={t("rangeTitle")} aria-label={t("rangeTitle")}>
        <Grid2X2 aria-hidden /><span>{t("rangeTool")}</span>
      </button>
    </DialogTrigger>
    {open && <RangeDialog {...props} close={() => setOpen(false)} />}
  </Dialog>
}

function RangeDialog({ doc, sheets, sheet, box, review, onApply, focusCell, close }: Props & { close: () => void }) {
  const t = useTranslations("studio")
  const color = useTranslations("sheetCondition")
  const menu = useTranslations("sheetList")
  const panes = useTranslations("sheetView")
  const numbers = useTranslations("sheetNumber")
  const numberSheet = doc.numberSheets?.get(sheet.name)
  const [number, setNumber] = useState<NumberChoice>("decimal")
  const originalView = currentView(doc, sheet.name, review)
  const pendingView = !!review.design.viewEdits?.some(edit => edit.sheet === sheet.name)
  const rowsAdded = !!review.design.sheetRows?.some(item => item.sheet === sheet.name)
  const [view, setView] = useState<ViewDraft>(() => ({ filter: !!originalView?.filter,
    rows: String(originalView?.rows ?? 0), columns: String(originalView?.columns ?? 0) }))
  const [options, setOptions] = useState("")
  const listAvailable = doc.listSheets?.has(sheet.name) ?? false
  const [from, setFrom] = useState(box.from)
  const [to, setTo] = useState(box.to)
  const anchor = selectAddress(sheet, box.from)
  const formula = anchor !== undefined && (doc.blocks[anchor].kind === "formula" || review.design.formulaCells?.has(anchor))
    ? review.value.get(anchor) ?? doc.blocks[anchor].text : ""
  const [mode, setMode] = useState<Mode>(formula ? "formula" : "fill")
  const [condition, setCondition] = useState<ConditionDraft>({ op: "greaterThan", low: "", high: "", color: "blue" })
  const colorAvailable = doc.conditions?.has(sheet.name) ?? false
  const locale = useLocale()
  const [drafts, setDrafts] = useState(() => rangeDrafts(formula, box.first.row === 1, locale))
  const [error, setError] = useState("")
  const [preview, setPreview] = useState<Preview>()
  const [page, setPage] = useState(0)
  const [dirty, setDirty] = useState(false)
  const applied = useRef(false)
  const body = useRef<HTMLDivElement>(null)
  const firstInput = useRef<HTMLInputElement>(null)
  let selected: RangeBox | undefined
  try { selected = locateRange(sheet, doc.blocks, from, to) } catch { /* a partially typed address */ }
  const command = mode === "number" ? { mode: "number" as const } :
    mode === "view" ? { mode: "view" as const } : mode === "list" ? { mode: "list" as const } :
    mode === "condition" ? { mode: "condition" as const, ...condition } : drafts[mode]
  const ready = command.mode === "number" ? !!numberSheet?.writable :
    command.mode === "view" ? !!originalView && !rowsAdded && !!view.rows && !!view.columns
    : command.mode === "condition"
    ? colorAvailable && !!command.low.trim() && (!twoBounds(command.op) || !!command.high.trim())
    : command.mode === "list" ? listAvailable && !!options.trim() : canPreview(command)
  const sortBlocked = mode === "sort" && (!doc.sheetAreas?.get(sheet.name)?.sortStyles || !!review.design.formulaCells?.size)
  const changes = preview && !("choice" in preview.result) && !("view" in preview.result) && !("rule" in preview.result) && !("list" in preview.result) ? preview.result.changes : undefined
  const pages = preview ? Math.ceil(preview.result.changes.length / pageSize) : 0
  const stale = preview && (preview.doc !== doc || preview.state !== review)
  function update() {
    setDirty(true)
    setError("")
  }
  function show(n: number) {
    setPage(n)
    if (body.current) body.current.scrollTop = 0
  }
  function check() {
    try {
      const result = command.mode === "condition"
        ? planCondition(doc, sheet, review, locateRange(sheet, doc.blocks, from, to), command)
        : command.mode === "list" ? planList(doc, sheet, review, locateRange(sheet, doc.blocks, from, to), options)
        : command.mode === "number" ? planNumbers(doc, sheet, review, locateRange(sheet, doc.blocks, from, to), number)
        : command.mode === "view" ? planView(doc, sheet, review, locateRange(sheet, doc.blocks, from, to), view)
        : planRange(doc, sheets, review, sheet.name, from, to, command)
      show(0)
      setPreview({ result, doc, state: review })
      setError("")
    } catch (problem) {
      if (problem instanceof RangeProblem) setError(t(problem.key, { cell: problem.cell }))
      else if (problem instanceof NumberProblem) setError(numbers(problem.code, { cell: problem.cell }))
      else if (problem instanceof ViewProblem) setError(panes(problem.code, { cell: problem.cell }))
      else if (problem instanceof ListProblem) setError(menu(problem.code, { cell: problem.cell }))
      else if (problem instanceof ConditionProblem) setError(color(problem.code, { cell: problem.cell }))
      else {
        const reason = problem instanceof DocumentProblem ? problem.code : ""
        setError(t(reason === "formulaCycle" ? "errorFormulaCycle" : reason === "formula" ? "errorFormula"
          : reason === "missingCell" ? "errorMissingCell" : reason === "limit" ? "errorLimit"
          : reason === "formulaRange" ? "errorFormulaRange" : reason === "noContent" ? "rangeNoEdit" : "errorInvalidValue"))
      }
    }
  }
  function apply() {
    if (!preview || stale || applied.current) return
    applied.current = true
    onApply(preview.result.review, preview.result.changes[0].index)
    close()
  }
  function back() {
    if (!preview) return close()
    setPreview(undefined)
    show(0)
  }
  return <DialogContent className="studio-shell sira-range-dialog" data-testid="range-dialog" showCloseButton={false}
    onInteractOutside={event => { if (dirty || preview) event.preventDefault() }}
    onOpenAutoFocus={event => { event.preventDefault(); firstInput.current?.focus({ preventScroll: true }); firstInput.current?.select() }}
    onCloseAutoFocus={event => {
      if (applied.current) {
        event.preventDefault()
        focusCell()
      }
    }}
    onEscapeKeyDown={event => { if (preview) { event.preventDefault(); back() } }}
    onPaste={event => event.stopPropagation()}
    onDragOver={event => { event.preventDefault(); event.stopPropagation() }}
    onDrop={event => { event.preventDefault(); event.stopPropagation() }}
    onKeyDown={event => {
      event.stopPropagation()
      if (event.repeat && (event.key === "Enter" || event.key === " ") && event.target instanceof HTMLButtonElement) event.preventDefault()
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") event.preventDefault()
    }}>
    <div className="studio-head">
      <DialogTitle><Grid2X2 aria-hidden />{t(preview ? "rangeCheckTitle" : "rangeTitle")}</DialogTitle>
      <button type="button" aria-label={t("close")} className="studio-close" onClick={close}><X /></button>
    </div>
    <div className="sira-range-body" ref={body}>
      <DialogDescription className="studio-caption sira-range-caption">
        <bdi>{sheet.name}</bdi>
        {selected && <span dir="ltr">{selected.label}</span>}
        {selected && <span>{t("rangeDimensions", { rows: selected.height, cols: selected.width })}</span>}
      </DialogDescription>

      {!preview ? <div className="sira-range-controls">
        <div className="sira-range-modes" role="group" aria-label={t("rangeAction")}>
          {modes.map(key => {
            const Icon = icons[key]
            return <button key={key} type="button" aria-pressed={mode === key} data-mode={key} data-testid={"range-mode-" + key}
              aria-label={key === "number" ? numbers("title") : key === "condition" ? color("title") : key === "list" ? menu("title") : undefined}
              onClick={() => { setMode(key); setError("") }}>
              <Icon aria-hidden />{key === "number" ? numbers("mode") : key === "view" ? panes("title") : key === "condition" ? color("mode") : key === "list" ? menu("mode") : t("rangeMode_" + key)}
            </button>
          })}
        </div>
        <div className="sira-range-fields">
          <div className="sira-range-pair">
            {(["from", "to"] as const).map(key => <label key={key}>{t(key === "from" ? "rangeFrom" : "rangeTo")}
              <input spellCheck={false} autoComplete="off" maxLength={10} dir="ltr" data-testid={"range-" + key}
                ref={key === "from" ? firstInput : undefined} value={key === "from" ? from : to}
                onChange={e => {
                  update()
                  const input = e.target.value.trim().toUpperCase()
                  if (key === "from") setFrom(input)
                  else setTo(input)
                }} />
            </label>)}
          </div>
          {command.mode === "number" ? <NumberFields sheet={numberSheet} choice={number}
            onChange={next => { update(); setNumber(next) }} /> :
          command.mode === "view" ? <ViewFields
            current={originalView} draft={view} box={selected} pending={pendingView} rowsAdded={rowsAdded}
            range={viewSuggestion(sheet, doc, review)}
            onSelectRange={(a, b) => { update(); setFrom(a); setTo(b) }}
            onChange={next => { update(); setView(next) }} /> :
          command.mode === "list" ? <ListFields input={options} available={listAvailable}
            onChange={next => { update(); setOptions(next) }} /> :
          command.mode === "condition" ? <ConditionFields available={colorAvailable} value={condition}
            onChange={next => { update(); setCondition(next) }} /> :
          command.mode === "sort" ? <RangeSort doc={doc} sheet={sheet} review={review} selected={selected} command={command}
            onSelectTable={end => { update(); setFrom("A1"); setTo(end) }}
            onChange={sort => { update(); setDrafts(previous => ({ ...previous, sort })) }} />
            : <RangeFields command={command} onChange={next => {
              update()
              setDrafts(previous => ({ ...previous, [next.mode]: next }))
            }} />}
          {mode !== "number" && mode !== "view" && mode !== "condition" && mode !== "list" && <p className="studio-caption">{t("rangeHelp_" + mode)}</p>}
        </div>
      </div> : <div className="sira-range-review" data-testid="range-preview">
        {"choice" in preview.result ? <NumberPreview result={preview.result} offset={page * pageSize} count={pageSize} /> :
        "view" in preview.result ? <ViewPreview result={preview.result} offset={page * pageSize} count={pageSize} /> :
        "list" in preview.result ? <ListPreview result={preview.result} offset={page * pageSize} count={pageSize} /> :
        "rule" in preview.result ? <ConditionPreview result={preview.result} offset={page * pageSize} count={pageSize} /> : changes && <>
        <p role="status">{t("rangeSummary", { count: changes.length, total: preview.result.box.count })}</p>
        <table aria-label={t("rangeCheckTitle")} data-converting={mode === "formula" && changes.every(c => !c.before.startsWith("="))}>
          <thead><tr><th scope="col">{t("rangeCell")}</th><th scope="col">{t("rangeBefore")}</th><th scope="col">{t("rangeAfter")}</th></tr></thead>
          <tbody>
            {changes.slice(page * pageSize, page * pageSize + pageSize).map(change => <tr key={change.index} data-edit={change.address}>
              <th scope="row" dir="ltr">{change.address}
                {change.source && <small>{t("rangeSortSource", { cell: change.source })}</small>}
              </th>
              {[change.before, change.after].map((value, i) => <td key={i} data-kind={change.kind}>
                <div dir="auto">{value || <em>{t("empty")}</em>}</div>
              </td>)}
            </tr>)}
          </tbody>
        </table>
        </> }

        {pages > 1 && <div className="sira-range-nav">
          <button type="button" aria-label={t("rangePrevious")} disabled={!page} onClick={() => show(page - 1)}><ChevronLeft /></button>
          <span aria-live="polite">{page + 1} / {pages}</span>
          <button type="button" aria-label={t("rangeNext")} disabled={page + 1 >= pages} onClick={() => show(page + 1)}><ChevronRight /></button>
        </div>}
        <p className="studio-caption">{mode === "number" ? numbers("confirm") : mode === "view" ? panes("confirm") : mode === "list" ? menu("confirm") : mode === "condition" ? color("confirm") : t(mode === "formula" ? "rangeConfirmFormula" : "rangeConfirm")}</p>
      </div>}
    </div>
    {(error || stale) && <p className="studio-error" role="alert">{stale ? t("rangeStale") : error}</p>}
    <div className="studio-bottom">
      <button type="button" onClick={back}>{preview && <ArrowLeft />}{t(preview ? "rangeBack" : "chartCancel")}</button>
      <button type="button" className="studio-primary" data-testid={preview ? "range-apply" : "range-check"}
        disabled={preview ? !!stale : !from || !to || sortBlocked || !ready}
        onClick={event => { if (event.detail <= 1) (preview ? apply : check)() }}>
        {preview ? <><Check />{t("rangeApply")}</> : <>{t("rangeCheck")}<ArrowRight /></>}
      </button>
    </div>
  </DialogContent>
}

"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import { useLocale, useTranslations } from "next-intl"
import { Check, FilePlus2, TableProperties, X } from "lucide-react"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { PensandoBars } from "@/components/pensando-bars"
import { DocumentProblem, requireValue, type EditableCopy } from "@/lib/documents/model"
import { openDocument, resultFile } from "@/lib/documents/studio"
import { checkSheetNames, nextSheetName, singleDraft } from "@/lib/documents/workbook-draft"
import { PIVOT_LIMITS, PIVOT_OPERATIONS, type PivotOperation, type PivotSource } from "@/lib/documents/workbook-pivot-data"
import "./studio-pivot.css"

type Props = {
  doc: EditableCopy
  sourceName: string
  sheet: string
  range: string
  materialize: () => Promise<ArrayBuffer>
  onEdit: (file: File, copy: EditableCopy, sheet: string) => void
  onClose: () => void
}

const messages: Partial<Record<DocumentProblem["code"], string>> = {
  chartRange: "pivotBadRange", chartHeader: "pivotBadHeader", chartValues: "pivotBadValue",
  analysisColumn: "pivotBadColumn", analysisSize: "pivotLimit", protected: "pivotBlocked",
}

function errorKey(cause: unknown) {
  if (!(cause instanceof DocumentProblem)) return "errorInvalid"
  return messages[cause.code] ?? "error" + cause.code[0].toUpperCase() + cause.code.slice(1)
}

type Snapshot = {
  bytes: ArrayBuffer
  source: PivotSource
  range: string
}

export function StudioPivot({ doc, sourceName, sheet, range, materialize, onEdit, onClose }: Props) {
  const t = useTranslations("studio")
  const locale = useLocale()
  const numbers = useMemo(() => new Intl.NumberFormat(locale, { maximumSignificantDigits: 15 }), [locale])
  const existing = useMemo(() => {
    const names = new Set(doc.blocks.flatMap(block => block.cell ? [block.cell.sheet] : []))
    return Array.from(names, name => singleDraft("", name))
  }, [doc])
  const [name, setName] = useState(() => nextSheetName(existing, t("analysisSummary")))
  const [address, setAddress] = useState(range)
  const [snapshot, setSnapshot] = useState<Snapshot>()
  const [group, setGroup] = useState(-1)
  const [value, setValue] = useState(-1)
  const [operation, setOperation] = useState<PivotOperation>("sum")
  const [custom, setCustom] = useState<string>()
  const [busy, setBusy] = useState<"" | "reading" | "creating">("")
  const [error, setError] = useState("")
  const working = useRef(false)
  const mounted = useRef(false)
  const field = useRef<HTMLSelectElement>(null)
  const columns = snapshot?.source.columns
  const caption = custom ?? t("pivotCaption", { op: t("analysisOp_" + operation), field: columns?.[value]?.name ?? "" })
  const totalLabel = t("pivotTotal")

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  useEffect(() => {
    if (snapshot) field.current?.focus({ preventScroll: true })
  }, [snapshot])

  const { preview, issue } = useMemo(() => {
    if (!snapshot) return {}
    try {
      checkSheetNames([...existing, singleDraft("", name)])
      return { preview: snapshot.source.preview({ group, value, operation, caption, totalLabel }) }
    } catch (cause) {
      return { issue: errorKey(cause) }
    }
  }, [snapshot, existing, name, group, value, operation, caption, totalLabel])
  const alert = error || issue

  function close() {
    if (!working.current) onClose()
  }
  async function inspect() {
    if (!address.trim() || working.current || snapshot) return
    const range = address.trim().toUpperCase()
    setBusy("reading")
    working.current = true
    setError("")
    try {
      const { inspectPivotSource } = await import("@/lib/documents/workbook-pivot")
      const bytes = await materialize()
      const source = await inspectPivotSource(bytes, { sheet, range })
      if (!mounted.current) return
      const firstGroup = source.columns.findIndex(c => c.kind === "text" && c.distinct <= PIVOT_LIMITS.groups)
      setGroup(firstGroup < 0 ? source.columns.findIndex(c => c.kind === "text") : firstGroup)
      setValue(source.columns.findIndex(c => c.kind === "number"))
      setAddress(range)
      setCustom(undefined)
      setSnapshot({ bytes, source, range })
    } catch (cause) {
      if (mounted.current) setError(errorKey(cause))
    } finally {
      working.current = false
      if (mounted.current) setBusy("")
    }
  }
  async function create() {
    if (!snapshot || !preview || alert || working.current) return
    setBusy("creating")
    working.current = true
    try {
      // Always write the exact local bytes the user reviewed. The writer
      // revalidates the range and verifies the reopened native table.
      const { appendPivotTable } = await import("@/lib/documents/workbook-pivot")
      const blob = await appendPivotTable(snapshot.bytes, {
        sheet, range: snapshot.range, group, value, operation, name, caption, totalLabel,
      })
      const file = resultFile(blob, sourceName, "xlsx", true)
      const copy = await openDocument(file)
      const cells = copy.blocks.filter(block => block.cell?.sheet === name)
      requireValue(cells.length === preview.length * 2 && cells.every(block => block.protectedText), "verify")
      if (mounted.current) onEdit(file, copy, name)
    } catch (cause) {
      if (mounted.current) setError(errorKey(cause))
    } finally {
      working.current = false
      if (mounted.current) setBusy("")
    }
  }

  return <Dialog open onOpenChange={open => { if (!open) close() }}>
    <DialogContent className="studio-shell studio-pivot" showCloseButton={false} data-testid="studio-pivot"
      onKeyDown={event => {
        event.stopPropagation()
        if (event.ctrlKey || event.metaKey) {
          if (event.key.toLowerCase() === "s") event.preventDefault()
          if (event.key === "Enter") { event.preventDefault(); void (snapshot ? create() : inspect()) }
        }
      }}
      onDragEnter={event => event.stopPropagation()} onDragOver={event => { event.stopPropagation(); event.preventDefault() }}
      onDrop={event => { event.stopPropagation(); event.preventDefault() }}>
      <div className="studio-head">
        <DialogTitle><TableProperties />{t("pivotTitle")}</DialogTitle>
        <button type="button" aria-label={t("close")} onClick={close} disabled={!!busy}><X /></button>
      </div>
      <div className="studio-pivot-scroll">
        <fieldset className="studio-pivot-body" disabled={!!busy} onChange={() => setError("")}>
          <DialogDescription>{t("pivotIntro", { sheet, file: sourceName })}</DialogDescription>
          <div className="studio-pivot-source">
            <label>{t("pivotRange")}
              <input spellCheck={false} autoComplete="off" value={address} data-testid="pivot-range" maxLength={23}
                onChange={e => { setSnapshot(undefined); setAddress(e.target.value) }}
                onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); void inspect() } }} />
            </label>
            {snapshot && <span role="status"><Check />{t("pivotSize", { n: snapshot.source.rows, columns: snapshot.source.columns.length })}</span>}
          </div>
          {!snapshot && <p>{t("pivotHint")}</p>}
          {columns && <div className="studio-pivot-config">
            <div className="studio-pivot-fields">
              <label>{t("analysisGroup")}
                <select value={group} ref={field} data-testid="pivot-group" onChange={e => setGroup(Number(e.target.value))}>
                  {columns.map((c, i) => c.kind === "text" && <option key={i} value={i}>{c.name}</option>)}
                </select>
              </label>
              <label>{t("analysisValues")}
                <select value={value} data-testid="pivot-value" onChange={e => { setValue(Number(e.target.value)); setCustom(undefined) }}>
                  {columns.map((c, i) => c.kind === "number" && <option key={i} value={i}>{c.name}</option>)}
                </select>
              </label>
              <label>{t("analysisMetric")}
                <select value={operation} data-testid="pivot-operation" onChange={e => {
                  setOperation(e.target.value as PivotOperation)
                  setCustom(undefined)
                }}>
                  {PIVOT_OPERATIONS.map(op => <option key={op} value={op}>{t("analysisOp_" + op)}</option>)}
                </select>
              </label>
              <label>{t("pivotName")}
                <input autoComplete="off" value={caption} data-testid="pivot-caption" onChange={e => setCustom(e.target.value)} />
              </label>
              <label>{t("appendName")}
                <input autoComplete="off" value={name} data-testid="pivot-name" onChange={e => setName(e.target.value)} />
              </label>
            </div>
            {preview && <div className="studio-pivot-report">
              <div className="studio-pivot-label" role="status">
                <strong>{t("pivotResults")}</strong>
                <span>{t("pivotRows", { n: preview.length - 2 })}</span>
              </div>
              <div className="studio-pivot-table" tabIndex={0} role="region" aria-label={t("pivotResults")}>
                <table data-testid="pivot-preview">
                  <thead><tr><th scope="col">{preview[0][0]}</th><th scope="col">{preview[0][1]}</th></tr></thead>
                  <tbody>{preview.slice(1, -1).map(([label, result], i) =>
                    <tr key={i}><th scope="row">{label}</th><td>{numbers.format(Number(result))}</td></tr>)}</tbody>
                  <tfoot><tr><th scope="row">{totalLabel}</th><td>{numbers.format(Number(preview[preview.length - 1][1]))}</td></tr></tfoot>
                </table>
              </div>
            </div>}
          </div>}
        </fieldset>
      </div>
      {alert && <div className="studio-error" role="alert">{t(alert, PIVOT_LIMITS)}</div>}
      <div className="studio-bottom">
        <div className="studio-status" role="status">
          {busy ? <><PensandoBars size={16} />{t(busy)}</> : t(snapshot ? "pivotNotice" : "appendLocal")}
        </div>
        {snapshot ?
          <button type="button" className="studio-primary" data-testid="pivot-submit" disabled={!!busy || !preview || !!alert}
            onClick={() => void create()}><FilePlus2 />{t("appendSubmit")}</button> :
          <button type="button" className="studio-primary" data-testid="pivot-read" disabled={!!busy || !address.trim()}
            onClick={() => void inspect()}><TableProperties />{t("pivotRead")}</button>}
      </div>
    </DialogContent>
  </Dialog>
}

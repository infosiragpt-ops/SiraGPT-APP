"use client"

import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react"
import { FilePlus2, FileUp, Sheet, X } from "lucide-react"
import { useTranslations } from "next-intl"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { PensandoBars } from "@/components/pensando-bars"
import { DocumentProblem, MAX_CHARS, requireValue, type EditableCopy } from "@/lib/documents/model"
import { readTableText } from "@/lib/documents/text-encoding"
import { columnName } from "@/lib/documents/structured-text"
import { checkSheetNames, nextSheetName, singleDraft, workbookData, type SheetDraft } from "@/lib/documents/workbook-draft"
import { openDocument, resultFile } from "@/lib/documents/studio"
import "./studio-add-sheet.css"

type Props = {
  doc: EditableCopy
  sourceName: string
  materialize: () => Promise<ArrayBuffer>
  tables: readonly string[]
  onEdit: (file: File, copy: EditableCopy, added: string) => void
  onClose: () => void
}

function errorKey(cause: unknown) {
  if (!(cause instanceof DocumentProblem)) return "errorInvalid"
  if (cause.code === "encoding") return "appendEncoding"
  if (cause.code === "protected") return "appendBlocked"
  if (cause.code === "invalidTable") return "appendTableError"
  return "error" + cause.code[0].toUpperCase() + cause.code.slice(1)
}

function inspect(input: SheetDraft, visible: SheetDraft[]) {
  try {
    checkSheetNames([...visible, input])
    if (!input.text.trim()) return { error: "" }
    const [{ rows }] = workbookData([input])
    const width = rows[0].length
    requireValue(rows.every(row => row.length === width), "invalidTable")
    return { rows, width, error: "" }
  } catch (cause) {
    return { error: errorKey(cause) }
  }
}

export function StudioAddSheet({ doc, sourceName, materialize, onEdit, onClose, tables }: Props) {
  const t = useTranslations("studio")
  const visible = useMemo(() => {
    const names = new Set(doc.blocks.flatMap(block => block.cell ? [block.cell.sheet] : []))
    return Array.from(names, name => singleDraft("", name))
  }, [doc])
  const [draft, setDraft] = useState(() => singleDraft("", nextSheetName(visible, t("sheetLabel"))))
  const [busy, setBusy] = useState<"reading" | "creating" | "">("")
  const [error, setError] = useState("")
  const [source, setSource] = useState("")
  const [show, setShow] = useState(false)
  const deferred = useDeferredValue(draft)
  const { rows, width = 0, error: issue } = useMemo(() => inspect(deferred, visible), [deferred, visible])
  const working = useRef(false)
  const mounted = useRef(false)
  const picker = useRef<HTMLInputElement>(null)
  const alert = error || (draft === deferred && issue)
  const ready = !!rows && draft === deferred && !error && !busy

  useEffect(() => {
    mounted.current = true
    function guard(e: BeforeUnloadEvent) { e.preventDefault(); e.returnValue = "" }
    if (draft.text) window.addEventListener("beforeunload", guard)
    return () => {
      mounted.current = false
      window.removeEventListener("beforeunload", guard)
    }
  }, [draft.text])

  function close() {
    if (!working.current && (!draft.text || window.confirm(t("appendDiscard")))) onClose()
  }
  function change(patch: Partial<SheetDraft>) {
    if (working.current) return
    if (patch.text && patch.text.length > MAX_CHARS) { setError("errorLimit"); return }
    if (patch.text != null) setSource("")
    setError("")
    setDraft(current => ({ ...current, ...patch }))
  }
  function replace(text: string, label: string) {
    if (text.length > MAX_CHARS) { setError("errorLimit"); return }
    if (draft.text && !window.confirm(t("appendReplace"))) return
    setDraft(current => ({ ...current, text: text.replace(/\r\n?/g, "\n"), math: false }))
    setSource(label)
    setError("")
    setShow(false)
  }
  async function read(file?: File) {
    if (!file || working.current) return
    working.current = true
    setBusy("reading")
    try {
      requireValue(/\.(csv|tsv|txt)$/i.test(file.name) && file.size > 0, "invalidTable")
      requireValue(file.size <= MAX_CHARS * 4, "limit")
      const { text } = readTableText(await file.arrayBuffer())
      if (mounted.current) replace(text.replace(/^\uFEFF/, ""), file.name)
    } catch (cause) {
      if (mounted.current) setError(cause instanceof DocumentProblem ? errorKey(cause) : "appendEncoding")
    } finally {
      working.current = false
      if (mounted.current) setBusy("")
    }
  }
  async function append() {
    if (!ready || working.current) return
    working.current = true
    setBusy("creating")
    try {
      const { appendWorksheet } = await import("@/lib/documents/workbook-append")
      const bytes = await materialize()
      const file = resultFile(await appendWorksheet(bytes, draft), sourceName, "xlsx", true)
      const copy = await openDocument(file)
      requireValue(copy.blocks.some(block => block.cell?.sheet === draft.name), "verify")
      if (mounted.current) onEdit(file, copy, draft.name)
    } catch (cause) {
      if (mounted.current) setError(errorKey(cause))
    } finally {
      working.current = false
      if (mounted.current) setBusy("")
    }
  }
  return (
    <Dialog open onOpenChange={open => { if (!open) close() }}>
      <DialogContent className="studio-shell studio-append" showCloseButton={false} data-testid="studio-add-sheet"
        onKeyDown={e => {
          e.stopPropagation()
          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") e.preventDefault()
          if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); void append() }
        }}
        onDragEnter={e => e.stopPropagation()} onDragOver={e => { e.stopPropagation(); e.preventDefault() }}
        onDrop={e => {
          e.stopPropagation()
          if (!e.dataTransfer.files.length) return
          e.preventDefault()
          if (e.dataTransfer.files.length === 1) void read(e.dataTransfer.files[0])
          else setError("appendTableError")
        }}>
        <div className="studio-head">
          <DialogTitle><Sheet />{t("appendTitle")}</DialogTitle>
          <button type="button" aria-label={t("close")} onClick={close} disabled={!!busy}><X /></button>
        </div>
        <div className="studio-append-scroll">
          <fieldset className="studio-append-body" disabled={!!busy}>
            <DialogDescription>{t("appendIntro", { file: sourceName })}</DialogDescription>
            <label>{t("appendName")}
              <input type="text" value={draft.name} onChange={e => change({ name: e.target.value })} autoComplete="off" />
            </label>
            <div className="studio-append-options">
              <button type="button" onClick={() => picker.current?.click()}><FileUp />{t("appendCsv")}</button>
              <input type="file" ref={picker} hidden data-testid="append-picker" accept=".csv,.tsv,.txt"
                onChange={e => { void read(e.currentTarget.files?.[0]); e.currentTarget.value = "" }} />
              {tables.length > 0 && <select aria-label={t("appendFromAnswer")} value="" onChange={event => {
                const index = Number(event.target.value)
                if (tables[index]) replace(tables[index], t("answerTable", { n: index + 1 }))
              }}>
                <option value="" disabled>{t("appendFromAnswer")}</option>
                {tables.map((_, i) => <option key={i} value={i}>{t("answerTable", { n: i + 1 })}</option>)}
              </select>}
              {source && <bdi>{source}</bdi>}
            </div>
            <label>{t("appendData")}
              <textarea spellCheck={false} data-testid="append-data" value={draft.text} placeholder={t("appendSample")}
                onChange={e => change({ text: e.target.value })} />
            </label>
            <label className="studio-append-math"><input type="checkbox" checked={draft.math}
              onChange={e => change({ math: e.target.checked })} />{t("math")}</label>
            <p>{t(draft.math ? "mathHint" : "appendValues")}</p>
            {rows && draft === deferred && <div className="studio-append-summary">
              <button type="button" aria-expanded={show} onClick={() => setShow(value => !value)}>
                {t(show ? "appendHide" : "appendPreview")}
              </button>
              <span>{t("appendSize", { count: rows.length, columns: width })}</span>
            </div>}
            {show && rows && draft === deferred && <div className="studio-append-table" data-testid="append-preview">
              <table>
                <thead><tr><th />{rows[0].slice(0, 8).map((_, i) => <th scope="col" key={i}>{columnName(i + 1)}</th>)}</tr></thead>
                <tbody>{rows.slice(0, 12).map((row, y) => <tr key={y}>
                  <th scope="row">{y + 1}</th>
                  {row.slice(0, 8).map((value, x) =>
                    <td key={x} data-value={typeof value}>{typeof value === "object" ? "=" + value.formula : value}</td>)}
                </tr>)}</tbody>
              </table>
              {(rows.length > 12 || width > 8) && <p>{t("previewLimit")}</p>}
            </div>}
          </fieldset>
        </div>
        {alert && <div className="studio-error" role="alert">{t(alert)}</div>}
        <div className="studio-bottom">
          <div className="studio-status" role="status">
            {busy ? <><PensandoBars size={16} />{t(busy)}</> : t("appendLocal")}
          </div>
          <button type="button" className="studio-primary" data-testid="append-submit" disabled={!ready} onClick={() => void append()}>
            <FilePlus2 />{t("appendSubmit")}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

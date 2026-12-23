"use client"

import { useEffect, useRef, useState, type DragEvent } from "react"
import { ArrowDown, ArrowUp, Check, Download, FilePlus2, FileStack, FileText, Pencil, Plus, X } from "lucide-react"
import { useTranslations } from "next-intl"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { PensandoBars } from "@/components/pensando-bars"
import { DocumentProblem, filename, type EditableCopy } from "@/lib/documents/model"
import { PDF_MERGE_LIMITS as limits } from "@/lib/documents/pdf-limits"
import { openDocument, resultFile, downloadCopy } from "@/lib/documents/studio"
import "./studio-pdf-merge.css"

type Current = { name: string; changed: boolean; materialize: () => Promise<Blob> }
type Input = { key: number; name: string; file?: File }
type Verified = { doc: EditableCopy; data: Blob; savedName?: string }
type Props = {
  initial: readonly File[]
  current?: Current
  onEdit: (file: File, copy: EditableCopy, saved: boolean) => void
  onClose: () => void
}

function check(files: readonly File[], count: number) {
  if (files.length + count > limits.files || files.reduce((n, file) => n + file.size, 0) > limits.bytes) return "mergeLimit"
  if (files.some(file => !/\.pdf$/i.test(file.name) || !file.size)) return "mergeType"
  return ""
}

function pickName(value: string, fallback: string, items: Input[]) {
  const name = filename(value || fallback, "pdf")
  const normalized = (text: string) => text.normalize("NFC").toLowerCase()
  const reserved = new Set(items.map(item => normalized(item.name)))
  if (!reserved.has(normalized(name))) return name
  const stem = Array.from(name.slice(0, -4)).slice(0, 88).join("")
  for (let copy = 2; ; copy++) {
    const candidate = stem + "-v" + copy + ".pdf"
    if (!reserved.has(normalized(candidate))) return candidate
  }
}

export function StudioPdfMerge({ initial, current, onEdit, onClose }: Props) {
  const t = useTranslations("studio")
  const picker = useRef<HTMLInputElement>(null)
  const sequence = useRef(initial.length + 1)
  const firstError = check(initial, current ? 1 : 0)
  const [items, setItems] = useState<Input[]>(() => [
    ...(current ? [{ key: 0, name: current.name }] : []),
    ...(firstError ? [] : initial.map((file, i) => ({ key: i + 1, name: file.name, file }))),
  ])
  const [name, setName] = useState(t("mergeDefaultName"))
  const [error, setError] = useState(firstError)
  const [busy, setBusy] = useState(false)
  const [verified, setVerified] = useState<Verified>()
  const [notice, setNotice] = useState("")
  const working = useRef(false)
  const mounted = useRef(false)
  const resultName = pickName(name, t("mergeDefaultName"), items)
  const done = verified?.savedName === resultName
  const limitValues = { count: limits.files, size: limits.bytes / 1024 ** 2, pages: limits.pages }

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  function update(next: Input[], status = "") {
    if (working.current) return
    setVerified(undefined)
    setNotice(status)
    setError("")
    setItems(next)
  }

  function add(files: File[]) {
    if (!files.length || working.current) return
    const all = [...items.flatMap(item => item.file ? [item.file] : []), ...files]
    const invalid = check(all, items.length + files.length - all.length)
    if (invalid) { setVerified(undefined); setNotice(""); setError(invalid); return }
    update([...items, ...files.map(file => ({ key: sequence.current++, name: file.name, file }))])
  }

  function move(i: number, offset: number) {
    const next = [...items]
    const [entry] = next.splice(i, 1)
    next.splice(i + offset, 0, entry)
    update(next, t("mergeMoved", { file: entry.name, position: i + offset + 1 }))
  }

  function drop(event: DragEvent) {
    event.preventDefault()
    event.stopPropagation()
    add(Array.from(event.dataTransfer.files))
  }

  async function combine() {
    if (items.length < 2 || working.current) return
    working.current = true
    setBusy(true)
    setError("")
    setNotice("")
    try {
      const { mergePdfFiles } = await import("@/lib/documents/pdf-merge")
      const inputs: Blob[] = []
      for (const item of items) {
        if (item.file) inputs.push(item.file)
        else if (current) inputs.push(await current.materialize())
        else throw new DocumentProblem("invalidPdf")
      }
      const data = await mergePdfFiles(inputs)
      // Reopen the exact output in the normal editor before offering a file.
      const doc = await openDocument(resultFile(data, resultName, "pdf", false))
      if (!doc.pdf) throw new DocumentProblem("verify")
      if (mounted.current) setVerified({ doc, data })
    } catch (cause) {
      if (!mounted.current) return
      const problem = cause instanceof DocumentProblem ? cause.code : "invalidPdf"
      setError(problem === "limit" ? "mergeLimit" : problem === "verify" ? "errorVerify"
        : ["unsafe", "protected"].includes(problem) ? "mergeBlocked" : "mergeInvalid")
    } finally {
      working.current = false
      if (mounted.current) setBusy(false)
    }
  }

  function deliver(edit: boolean) {
    if (!verified || working.current) return
    const file = resultFile(verified.data, resultName, "pdf", false)
    if (edit) onEdit(file, verified.doc, done)
    else {
      downloadCopy(file)
      setVerified({ ...verified, savedName: file.name })
    }
  }

  return (
    <Dialog open onOpenChange={open => { if (!open && !working.current) onClose() }}>
      <DialogContent className="studio-shell studio-merge" showCloseButton={false} data-testid="pdf-merge"
        onDrop={drop} onDragEnter={e => e.stopPropagation()} onDragOver={e => { e.stopPropagation(); e.preventDefault() }}
        onKeyDown={e => {
          e.stopPropagation()
          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") { e.preventDefault(); deliver(false) }
        }}>
        <div className="studio-head">
          <DialogTitle><FileStack />{t("mergeTitle")}</DialogTitle>
          <button type="button" aria-label={t("close")} disabled={busy} onClick={onClose}><X /></button>
        </div>
        <div className="studio-merge-body">
          <DialogDescription>{t("mergeHelp", limitValues)}</DialogDescription>
          <input ref={picker} hidden multiple data-testid="merge-picker" type="file" accept=".pdf,application/pdf"
            onChange={e => { add(Array.from(e.currentTarget.files ?? [])); e.currentTarget.value = "" }} />
          <ol aria-label={t("mergeOrder")}>
            {items.map((item, i) => (
              <li key={item.key} data-testid="merge-input">
                <span aria-hidden>{i + 1}</span>
                <FileText aria-hidden />
                <div><bdi title={item.name}>{item.name}</bdi>
                  <small>{item.file ? t("mergeSize", { size: Math.ceil(item.file.size / 1024) })
                    : t(current?.changed ? "mergeChanges" : "mergeCurrent")}</small>
                </div>
                <button type="button" aria-label={t("mergeUp", { n: i + 1 })} disabled={busy || !i}
                  onClick={() => move(i, -1)}><ArrowUp /></button>
                <button type="button" aria-label={t("mergeDown", { n: i + 1 })} disabled={busy || i + 1 === items.length}
                  onClick={() => move(i, 1)}><ArrowDown /></button>
                <button type="button" aria-label={t("mergeRemove", { n: i + 1 })} disabled={busy}
                  onClick={() => update(items.filter(other => item !== other))}><X /></button>
              </li>
            ))}
          </ol>
          <button type="button" className="merge-add" disabled={busy || items.length >= limits.files}
            onClick={() => picker.current?.click()}>{items.length ? <Plus /> : <FilePlus2 />}{t("mergeAdd")}</button>
          <label>{t("mergeFileName")}
            <input type="text" autoComplete="off" maxLength={96} value={name} placeholder={t("mergeDefaultName")}
              onChange={e => setName(e.currentTarget.value)} disabled={busy} />
          </label>
          <p className="merge-condition">{t("mergeCaution")}</p>
        </div>
        <div className="merge-feedback">
          {error && <div className="studio-error" role="alert">{t(error, limitValues)}</div>}
          <div role="status" className="merge-notice">
            {busy ? <><PensandoBars size={16} />{t("mergeWorking")}</> :
              verified ? <><Check /> <bdi>{t(done ? "mergeSaved" : "mergeReady", { name: resultName, count: verified.doc.pdf!.count })}</bdi></> : notice}
          </div>
        </div>
        <div className="studio-bottom">
          {verified ? <>
            <button type="button" data-testid="merge-edit" onClick={() => deliver(true)}><Pencil />{t("mergeEdit")}</button>
            <button type="button" data-testid="merge-download" className="studio-primary" onClick={() => deliver(false)}>
              <Download />{t("download")}
            </button>
          </> : <>
            <button type="button" disabled={busy} onClick={onClose}>{t("mergeCancel")}</button>
            <button type="button" data-testid="merge-submit" className="studio-primary" disabled={busy || items.length < 2}
              onClick={() => void combine()}><FileStack />{t("mergeAction")}</button>
          </>}
        </div>
      </DialogContent>
    </Dialog>
  )
}

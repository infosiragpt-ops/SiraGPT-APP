"use client"

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { useLocale, useTranslations } from "next-intl"
import { ArrowUpRight, BookOpen, Check, Download, FileSpreadsheet, FileText, ListFilter, Plus, Tags, Trash2, Upload, X } from "lucide-react"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { useTextareaSelection } from "@/lib/chat/use-textarea-selection"
import { downloadCopy, resultFile } from "@/lib/documents/studio"
import {
  addCategory, assign, dictionary, evidence, issue, limits, passage, prepare, previewDictionary, restore,
  type Analysis, type Assignment, type BookPreview, type Category, type Source,
} from "@/lib/documents/word-categories"
import { passageCounts, passageReport, reviewedPassages, type PassageFilter } from "@/lib/documents/word-passage-review"
import { BookReview, SelectedCode } from "./studio-codebook-preview"
import "./studio-word-categories.css"

type Props = { materialize: () => Promise<ArrayBuffer>; changed: boolean; onClose: () => void }
type Format = "xlsx" | "qdc" | "docx"

function firstCode(codes: readonly Category[]) {
  return (codes.find(code => code.codable !== false) ?? codes[0])?.guid ?? ""
}

function PassageReview({ state, filter, change, download, draft, rows }: {
  state: Analysis
  filter?: PassageFilter
  change: (value?: PassageFilter) => void
  download: () => void
  draft: boolean
  rows: readonly Assignment[]
}) {
  const t = useTranslations("codes")
  if (!state.links.length) return null
  const options = (exclude?: string) => state.codes.filter(c => c.guid !== exclude && c.codable !== false).map(c =>
    <option key={c.guid} value={c.guid}>{c.name}</option>)
  return <section className="codes-review" data-testid="codes-review">
    <button type="button" aria-expanded={!!filter} onClick={() => change(filter ? undefined : {
      primary: state.links[0].guid, secondary: "", relation: "intersection",
    })}>
      <ListFilter aria-hidden />{t(filter ? "showAll" : "review")}
    </button>
    {filter && <div className="codes-review-body">
      <div className="codes-filters">
        <label>{t("first")}
          <select data-testid="codes-first" value={filter.primary} onChange={event => {
            const primary = event.target.value
            change({ ...filter, primary, secondary: primary === filter.secondary ? "" : filter.secondary })
          }}>{options()}</select>
        </label>
        <label>{t("second")}
          <select data-testid="codes-second" value={filter.secondary}
            onChange={event => change({ ...filter, secondary: event.target.value })}>
            <option value="">{t("alone")}</option>
            {options(filter.primary)}
          </select>
        </label>
        {filter.secondary && <label>{t("relation")}
          <select data-testid="codes-relation" value={filter.relation}
            onChange={event => change({ ...filter, relation: event.target.value === "paragraph" ? "paragraph" : "intersection" })}>
            <option value="intersection">{t("intersection")}</option>
            <option value="paragraph">{t("paragraphScope")}</option>
          </select>
        </label>}
      </div>
      <p className="studio-caption">{t(!filter.secondary ? "aloneHelp" : filter.relation === "paragraph" ? "paragraphHelp" : "intersectHelp")}</p>
      <div className="codes-review-export">
        <strong role="status" data-testid="codes-counts">{rows.length ? t("counts", passageCounts(rows)) : t("noMatch")}</strong>
        <button type="button" disabled={!rows.length || draft} onClick={download} data-testid="codes-report">
          <FileText aria-hidden />{t("report")}
        </button>
      </div>
      <p className="studio-caption">{t("reportScope")}</p>
    </div>}
  </section>
}

export default function StudioWordCategories({ materialize, changed, onClose }: Props) {
  const t = useTranslations("codes")
  const language = useLocale().startsWith("es") ? "es" : "en"
  const [snapshot] = useState(() => materialize)
  const [source, setSource] = useState<Source>()
  const [state, setState] = useState<Analysis>({ codes: [], links: [] })
  const [filter, setFilter] = useState<PassageFilter>()
  const rows = useMemo(() => filter ? reviewedPassages(state, filter) : state.links, [state, filter])
  const [saved, setSaved] = useState<Analysis>()
  const [reference, setReference] = useState(!changed)
  const [active, setActive] = useState("")
  const [name, setName] = useState("")
  const [description, setDescription] = useState("")
  const [memo, setMemo] = useState("")
  const [paragraph, setParagraph] = useState(0)
  const [jump, setJump] = useState<Assignment>()
  const [failure, setFailure] = useState<ReturnType<typeof issue>>()
  const [notice, setNotice] = useState<"downloaded" | "restored" | "imported">()
  const [preview, setPreview] = useState<BookPreview>()
  const [busy, setBusy] = useState(false)
  const mounted = useRef(false)
  const running = useRef(false)
  const input = useRef<HTMLInputElement>(null)
  const book = useRef<HTMLInputElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const returning = useRef(false)
  const editor = useRef<HTMLTextAreaElement>(null)
  const { bind, selected, selection } = useTextareaSelection(editor, true)
  const text = source?.paragraphs.get(paragraph) ?? ""
  const draft = Boolean(name || description || memo)
  const unsaved = !!preview || draft || (state.codes.length > 0 && (saved !== state || !reference))
  const quote = text.slice(selection.start, selection.end)
  const selectedCode = state.codes.find(code => code.guid === active)
  const inUse = state.links.some(item => item.guid === active) || state.codes.some(item => item.parent === active)
  const options = useMemo(() => source && Array.from(source.paragraphs, ([n, value]) =>
    <option key={n} value={n}>{n} · {Array.from(value).slice(0, 68).join("")}</option>), [source])

  useEffect(() => {
    let live = true
    mounted.current = true
    void Promise.resolve().then(async () => {
      try {
        if (!live) return
        const doc = await prepare(await snapshot())
        if (!live) return
        setSource(doc)
        setParagraph(doc.paragraphs.keys().next().value!)
      } catch (error) {
        if (live) setFailure(issue(error))
      }
    })
    return () => { live = false; mounted.current = false }
  }, [snapshot])
  useEffect(() => {
    if (!unsaved) return
    const leave = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = true }
    window.addEventListener("beforeunload", leave)
    return () => window.removeEventListener("beforeunload", leave)
  }, [unsaved])
  useLayoutEffect(() => {
    const node = editor.current
    if (!jump || !node || jump.paragraph !== paragraph) return
    node.focus()
    node.setSelectionRange(jump.start, jump.end)
    selected(node)
    setJump(undefined)
  }, [jump, paragraph, selected])

  useLayoutEffect(() => {
    if (preview || !returning.current) return
    returning.current = false
    trigger.current?.focus()
  }, [preview])

  function clear() { setFailure(undefined); setNotice(undefined) }
  function close() {
    if (preview) { finishImport(false); return }
    if (!running.current && (!unsaved || window.confirm(t("discard")))) onClose()
  }
  function add() {
    clear()
    try {
      const next = addCategory(state, name, description)
      setState(next)
      setFilter(undefined)
      setActive(next.codes.at(-1)!.guid)
      setName("")
      setDescription("")
    } catch (error) { setFailure(issue(error)) }
  }
  function apply() {
    const node = editor.current
    if (!node || !source || node.value !== text) return
    clear()
    try {
      const range = passage(source, paragraph, node.selectionStart, node.selectionEnd)
      const next = assign(source, state, { ...range, guid: active, memo })
      setState(next)
      setFilter(undefined)
      setMemo("")
    } catch (error) { setFailure(issue(error)) }
  }
  async function run(task: (doc: Source) => Promise<void>) {
    if (!source || running.current) return
    running.current = true
    setBusy(true)
    clear()
    try { await task(source) }
    catch (error) { if (mounted.current) setFailure(issue(error)) }
    finally {
      running.current = false
      if (mounted.current) setBusy(false)
    }
  }
  function download(format: Format) {
    void run(async doc => {
      const blob = format === "xlsx" ? await evidence(doc, state, language)
        : format === "qdc" ? await dictionary(state) : doc.snapshot
      if (!mounted.current) return
      downloadCopy(resultFile(blob, "Studio-" + doc.digest.slice(0, 12), format, false))
      if (format === "xlsx") setSaved(state)
      if (format === "docx") setReference(true)
      setNotice("downloaded")
    })
  }
  function downloadPassages() {
    if (!filter || !rows.length || draft) return
    void run(async doc => {
      const file = await passageReport(doc, state, filter, language)
      if (!mounted.current) return
      const prefix = language === "es" ? "Pasajes-" : "Passages-"
      downloadCopy(resultFile(file, prefix + doc.digest.slice(0, 12), "docx", false))
      // A report intentionally omits memos and other codes. It cannot
      // replace the complete workbook or the underlying reference file.
      setNotice("downloaded")
    })
  }
  function readBook(file: File) {
    if (draft || preview) return
    clear()
    if (!/\.qdc$/i.test(file.name) || !file.size || file.size > limits.book) {
      setFailure("invalidBook")
      return
    }
    void run(async doc => {
      const plan = previewDictionary(doc, state, await file.arrayBuffer())
      if (mounted.current) setPreview(plan)
    })
  }
  function finishImport(accept: boolean) {
    if (!preview || running.current) return
    if (accept && preview.added.size) {
      setState(preview.next)
      setFilter(undefined)
      const code = preview.incoming.find(item => preview.added.has(item.guid) && item.codable !== false)
      setActive(code?.guid ?? (active || firstCode(preview.next.codes)))
      setNotice("imported")
    }
    returning.current = true
    setPreview(undefined)
  }
  function resume(file: File) {
    if (!/\.xlsx$/i.test(file.name) || !file.size || file.size > limits.bytes) { setFailure("workbook"); return }
    void run(async doc => {
      const next = await restore(doc, await file.arrayBuffer())
      if (!mounted.current || ((state.codes.length || draft) && !window.confirm(t("replace")))) return
      setState(next)
      setFilter(undefined)
      setSaved(next)
      setActive(firstCode(next.codes))
      setName("")
      setDescription("")
      setMemo("")
      setNotice("restored")
    })
  }
  return <Dialog open onOpenChange={value => { if (!value) close() }}>
    <DialogContent className="studio-shell studio-codes" data-testid="word-categories" showCloseButton={false}
      onKeyDown={event => {
        event.stopPropagation()
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") event.preventDefault()
      }}
      onDragEnter={event => event.stopPropagation()} onDragOver={event => { event.stopPropagation(); event.preventDefault() }}
      onDrop={event => { event.preventDefault(); event.stopPropagation() }} onPaste={event => event.stopPropagation()}>
      <div className="studio-head">
        <DialogTitle><Tags aria-hidden />{t("title")}</DialogTitle>
        <button type="button" className="studio-close" disabled={busy} onClick={close} aria-label={t(preview ? "cancelImport" : "close")}><X aria-hidden /></button>
      </div>
      <div className="codes-scroll" aria-busy={busy}>
        <DialogDescription className="studio-caption">{t("intro")}</DialogDescription>
        {!source && !failure && <p role="status">{t("opening")}</p>}
        {preview && <BookReview preview={preview} />}
        {source && <fieldset className="codes-body" hidden={!!preview} disabled={busy || !!preview}>
          <div className="codes-files">
            <p>{t("scope", { n: source.paragraphs.size })}</p>
            <input ref={book} hidden type="file" accept=".qdc" data-testid="codes-book" onChange={event => {
              const file = event.target.files?.[0]
              event.target.value = ""
              if (file) readBook(file)
            }} />
            <button type="button" ref={trigger} disabled={draft} onClick={() => book.current?.click()}>
              <BookOpen aria-hidden />{t("importBook")}
            </button>
            <input ref={input} hidden type="file" accept=".xlsx" data-testid="codes-file" onChange={event => {
              const file = event.target.files?.[0]
              event.target.value = ""
              if (file) resume(file)
            }} />
            <button type="button" onClick={() => input.current?.click()}><Upload aria-hidden />{t("resume")}</button>
          </div>
          {changed && <div className="codes-files codes-revised">
            <p>{t("revised")}</p>
            <button type="button" data-testid="codes-source" onClick={() => download("docx")}>
              {reference ? <Check aria-hidden /> : <Download aria-hidden />}{t("reference")}
            </button>
          </div>}
          <div className="codes-grid">
            <section>
              <label>{t("source")}
                <select data-testid="codes-paragraph" value={paragraph} onChange={event => {
                  clear()
                  setParagraph(Number(event.target.value))
                }}>
                  {options}
                </select>
              </label>
              <textarea ref={bind} key={paragraph} value={text} dir="auto" aria-label={t("read")} inputMode="none"
                spellCheck={false} autoComplete="off" aria-readonly="true" data-testid="codes-text"
                onSelect={event => selected(event.currentTarget)}
                onCut={event => event.preventDefault()} onPaste={event => event.preventDefault()}
                onChange={event => { event.currentTarget.value = text; selected(event.currentTarget) }} />
              <div className="codes-quote" data-testid="codes-range">
                <span>{quote ? t("span", selection) : t("choose")}</span>
                {quote && <p dir="auto">{quote}</p>}
              </div>
            </section>
            <section>
              <label>{t("name")}
                <input value={name} dir="auto" maxLength={limits.name} autoComplete="off" placeholder={t("example")}
                  data-testid="codes-name" onChange={e => { clear(); setName(e.target.value) }} />
              </label>
              <label>{t("description")}
                <input value={description} dir="auto" maxLength={limits.description} autoComplete="off"
                  onChange={e => { clear(); setDescription(e.target.value) }} />
              </label>
              <button type="button" data-testid="codes-create" onClick={add} disabled={!name.trim()}>
                <Plus aria-hidden />{t("add")}
              </button>
              {state.codes.length > 0 && <>
                <div className="codes-pick">
                  <label>{t("active")}
                    <select data-testid="codes-active" value={active} onChange={e => { clear(); setActive(e.target.value) }}>
                      {state.codes.map(code => <option key={code.guid} value={code.guid}>
                        {code.parent ? "↳ " : ""}{code.name}{code.codable === false ? " · " + t("group") : ""}
                      </option>)}
                    </select>
                  </label>
                  <button type="button" aria-label={t("removeCode")} title={t("removeCode")} disabled={inUse || !!memo}
                    onClick={() => {
                      if (!window.confirm(t("confirmCode"))) return
                      const codes = state.codes.filter(code => code.guid !== active)
                      setState({ ...state, codes })
                      setFilter(undefined)
                      setActive(firstCode(codes))
                      clear()
                    }}><Trash2 aria-hidden /></button>
                </div>
                {selectedCode && <SelectedCode item={selectedCode} codes={state.codes} />}
                <label>{t("memo")}
                  <input value={memo} dir="auto" maxLength={limits.memo} autoComplete="off" data-testid="codes-memo"
                    onChange={e => { clear(); setMemo(e.target.value) }} />
                </label>
              </>}
              <button type="button" className="studio-primary" data-testid="codes-assign"
                disabled={!selectedCode || selectedCode.codable === false || !quote.trim() || !!name || !!description} onClick={apply}>
                <Tags aria-hidden />{t("assign")}
              </button>
            </section>
          </div>
          <PassageReview state={state} filter={filter} rows={rows} draft={draft} download={downloadPassages}
            change={value => { clear(); setFilter(value) }} />
          <h3>{t("assignments", { n: rows.length })}</h3>
          {!state.links.length && <p className="studio-caption">{t("empty")}</p>}
          <ol>
            {rows.map(link => <li key={[link.paragraph, link.start, link.end, link.guid].join("/")} data-testid="codes-link">
              <button type="button" title={t("locate", { n: link.paragraph })} onClick={() => {
                clear()
                setParagraph(link.paragraph)
                setJump(link)
              }}>
                <strong>{t("paragraph", { n: link.paragraph })} · <bdi>{state.codes.find(c => c.guid === link.guid)?.name}</bdi>
                  <ArrowUpRight aria-hidden /></strong>
                <span dir="auto">{link.quote}</span>
                {link.memo && <small dir="auto">{link.memo}</small>}
              </button>
              <button type="button" aria-label={t("remove")} onClick={() => {
                if (!window.confirm(t("confirmRemove"))) return
                clear()
                const links = state.links.filter(item => item !== link)
                if (!links.length) setFilter(undefined)
                setState({ ...state, links })
              }}><Trash2 aria-hidden /></button>
            </li>)}
          </ol>
          <p className="studio-caption">{t("help")}</p>
        </fieldset>}
      </div>
      {failure && <div role="alert" className="studio-error">{t("errors." + failure)}</div>}
      {preview ? <div className="studio-bottom codes-confirm">
        <button type="button" data-testid="codes-cancel" onClick={() => finishImport(false)}>
          {t(preview.added.size ? "cancel" : "back")}
        </button>
        {preview.added.size > 0 && <button type="button" className="studio-primary" data-testid="codes-import"
          onClick={() => finishImport(true)}><Check aria-hidden />{t("applyImport", { n: preview.added.size })}</button>}
      </div> : <div className="studio-bottom">
        <div className="studio-status" role="status">{notice ? t(notice) : draft ? t("draft") : t("assignments", { n: state.links.length })}</div>
        <button type="button" disabled={!state.codes.length || draft || busy} data-testid="codes-qdc" onClick={() => download("qdc")}>
          <Download aria-hidden />{t("library")}
        </button>
        <button type="button" className="studio-primary" disabled={!state.codes.length || draft || busy}
          data-testid="codes-xlsx" onClick={() => download("xlsx")}>
          <FileSpreadsheet aria-hidden />{t("workbook")}
        </button>
      </div>}
    </DialogContent>
  </Dialog>
}

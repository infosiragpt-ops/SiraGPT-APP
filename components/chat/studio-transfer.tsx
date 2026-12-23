"use client"

import { useEffect, useId, useMemo, useRef, useState } from "react"
import { useLocale, useTranslations } from "next-intl"
import { Check, Download, Eye, FileOutput, X } from "lucide-react"
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { PensandoBars } from "@/components/pensando-bars"
import { type CodeEntry, codeTree, codebook } from "@/lib/documents/codebook"
import { ChartKind, Plot } from "./studio-chart"
import { slidePlot, type SlidePlot } from "@/lib/documents/slide-plot-data"
import { DocumentProblem } from "@/lib/documents/model"
import { transferInput, type TransferValues } from "@/lib/documents/transfer-numbers"
import { analyzeTable, emptyTablePlan, isPlanned } from "@/lib/documents/table-analysis"
import { StudioStatistics } from "./studio-statistics"
import { study, type StudyChoice } from "@/lib/documents/statistical-study"
import { studyWorkbook } from "@/lib/documents/statistical-report"
import { statisticalSav } from "@/lib/documents/statistical-sav"
import { StudioAnalysis } from "./studio-analysis"
import { type Measure, statistics } from "@/lib/documents/statistics"
import { createDocument, downloadCopy, resultFile } from "@/lib/documents/studio"
import {
  type TransferSource, delimitedTable, jiraTable, tablePage, visibleRange, workbookTable,
} from "@/lib/documents/table-transfer"
import "./studio-transfer.css"

const output = {
  xlsx: ["transferSpreadsheet", "transferPlain"],
  pptx: ["transferChart", "transferChartHelp"],
  csv: ["transferCsv", "transferDelimited"],
  tsv: ["transferTab", "transferDelimited"],
  sps: ["transferStats", "transferSpsHelp"],
  qdc: ["transferLabels", "transferCodeHelp"],
  jira: ["transferJira", "transferIssueHelp"],
  atlas: ["transferAtlas", "transferAtlasHelp"],
  html: ["transferWiki", "transferHtmlHelp"],
} as const
type Target = keyof typeof output
function extensionFor(target: Target) {
  return target === "atlas" ? "json" : target === "jira" ? "csv" : target
}
const problem = (cause: unknown) => cause instanceof DocumentProblem ?
  "error" + cause.code[0].toUpperCase() + cause.code.slice(1) : "errorInvalid"

function TableSample({ rows }: { rows: string[][] }) {
  const t = useTranslations("studio")
  const partial = rows.length > 21 || rows[0].length > 16 ||
    rows.slice(0, 21).some(row => row.slice(0, 16).some(value => value.length > 256))
  return <>
    <div className="transfer-scroll" tabIndex={0} role="region" aria-label={t("transferPreview")}>
      <table>
        <thead><tr>{rows[0].slice(0, 16).map((name, i) =>
          <th scope="col" dir="auto" key={i}>{Array.from(name).slice(0, 256).join("")}</th>)}</tr></thead>
        <tbody>{rows.slice(1, 21).map((row, i) => <tr key={i}>{row.slice(0, 16).map((value, j) =>
          <td key={j} dir="auto">{Array.from(value).slice(0, 256).join("")}</td>)}</tr>)}</tbody>
      </table>
    </div>
    {partial && <p className="studio-caption">{t("transferPartial")}</p>}
  </>
}

function CodeSample({ entries }: { entries: CodeEntry[] }) {
  const t = useTranslations("studio")
  return <>
    <ol className="transfer-scroll transfer-tree" tabIndex={0} aria-label={t("transferPreview")}>
      {entries.slice(0, 100).map(entry => <li key={entry.name} style={{ paddingInlineStart: Math.min(9, entry.depth) * .8 + .8 + "rem" }}>
        <i style={{ backgroundColor: entry.color || "var(--studio-blue)" }} />
        <span><strong dir="auto">{entry.name}</strong>
          {entry.description && <span dir="auto">{entry.description}</span>}</span>
      </li>)}
    </ol>
    {entries.length > 100 && <p className="studio-caption">{t("transferPartial")}</p>}
  </>
}

function VariableSample({ analysis, onChange, commands }: {
  commands: string
  analysis: ReturnType<typeof statistics>
  onChange: (index: number, measure: Measure) => void
}) {
  const t = useTranslations("studio")
  return <>
    <div className="transfer-scroll" tabIndex={0} role="region" aria-label={t("transferPreview")}>
      <table>
        <thead><tr><th>{t("transferSpsName")}</th><th>{t("transferSpsLevel")}</th><th>{t("transferSpsMissing")}</th></tr></thead>
        <tbody>{analysis.variables.map(({ name, label, numeric, measure, categories, missing, isDate }, i) => (
          <tr key={name}>
            <td><span className="studio-caption">{name} · </span><bdi>{label}</bdi>
              {categories.length > 0 && <details>
                <summary>{t("transferSpsCount", { count: categories.length })}</summary>
                {categories.map((value, j) => <div key={j}>{j + 1} · <bdi>{value}</bdi></div>)}
              </details>}
            </td>
            <td>
              {isDate ? <span data-testid={"transfer-day-" + i}>{t("transferDay")}</span>
                : <select aria-label={t("transferSpsField", { label })} disabled={!numeric} value={measure}
                onChange={event => onChange(i, event.target.value as Measure)}>
                <option value="scale">{t("transferSpsScale")}</option>
                <option value="nominal">{t("transferSpsCategory")}</option>
              </select>}
            </td>
            <td>{missing}</td>
          </tr>
        ))}</tbody>
      </table>
    </div>
    <details className="transfer-source">
      <summary>{t("transferSpsSource")}</summary>
      <pre dir="ltr" tabIndex={0}>{analysis.text + commands}</pre>
    </details>
  </>
}

function prepare(input: string[][], category: boolean, target: Target, choices: ReadonlyMap<number, Measure>,
  name: string, spanish: boolean, kind: SlidePlot["kind"], dateColumns?: ReadonlySet<number>) {
  try {
    const rows = target === "jira" ? jiraTable(input) : input
    const plot = target === "pptx" ? slidePlot(rows, kind, name) : null
    const analysis = target === "sps" ? statistics(rows, choices, dateColumns) : null
    const codes = target === "qdc" ? codeTree(rows) : null
    const text = target === "csv" || target === "jira" ? delimitedTable(rows, ",")
      : target === "tsv" ? delimitedTable(rows, "\t")
        : target === "html" ? tablePage(rows, name, spanish)
          : analysis?.text
    async function file(commands: string) {
      const extension = extensionFor(target)
      if (target === "atlas") {
        const { atlasTable } = await import("@/lib/documents/atlassian-create")
        return resultFile(atlasTable(rows), name, extension, false)
      }
      const blob = extension === "xlsx" ? await workbookTable(rows, { category })
        : extension === "pptx" ? await (await import("@/lib/documents/slide-chart-deck")).chartPresentation(rows, kind, name)
          : await createDocument(extension, codes ? codebook(codes) : text! + commands)
      return resultFile(blob, name, extension, false)
    }
    return { rows, analysis, codes, plot, file } as const
  } catch (error) { return { error: problem(error) } as const }
}

function TransferDialog({ source, dismiss, onBusy }: {
  source: TransferSource
  dismiss: () => void
  onBusy: (value: boolean) => void
}) {
  const t = useTranslations("studio")
  const locale = useLocale()
  const spanish = locale.startsWith("es")
  const [plan, setPlan] = useState(emptyTablePlan)
  const [choice, setChoice] = useState<StudyChoice | null>(null)
  const [target, setTarget] = useState<Target>("xlsx")
  const [values, setValues] = useState<TransferValues | "">("")
  const valueHint = useId()
  const [kind, setKind] = useState<SlidePlot["kind"]>("column")
  const [range, setRange] = useState(source.mode === "sheet" ? visibleRange(source.sheet) : "")
  const [choices, setChoices] = useState<ReadonlyMap<number, Measure>>(new Map())
  const [name, setName] = useState(t("transferFile"))
  const [failure, setFailure] = useState("")
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  const current = useRef(false)
  const active = useRef(false)
  const previewAnchor = useRef<HTMLDivElement>(null)
  useEffect(() => {
    current.current = true
    return () => { current.current = false }
  }, [])
  const title = name.trim() || t("transferFile")
  const original = useMemo(() => {
    try { return transferInput(source, range) }
    catch (cause) { return { error: problem(cause), rows: undefined, formats: undefined } }
  }, [source, range])
  const { formats } = original
  const planned = isPlanned(plan)
  const dateChoice = target === "sps" && !!formats?.dates
  const allowIso = dateChoice && !planned && formats?.canIso
  const allowShown = !planned && formats?.canShow && ["csv", "tsv", "html", "jira", "qdc", "atlas"].includes(target)
  const choose = !!(dateChoice || allowShown)
  const available = values === "stored" || values === "shown" && allowShown || (values === "iso" || values === "native") && allowIso
  const valueMode = !choose ? "stored" : available ? values : ""
  const dateColumns = valueMode === "native" ? formats?.dateColumns : undefined
  const view = useMemo(() => {
    if (!original.rows) return { error: original.error, report: null }
    try {
      if (!planned) {
        const mode = valueMode === "native" ? "iso" : valueMode
        const rows = formats && (mode === "shown" || mode === "iso") ? formats.convert(mode) : original.rows
        return { rows, report: null }
      }
      const op = plan.summary
      const field = op && op.operation !== "count" && original.rows[0][op.value]?.trim()
      const report = analyzeTable(original.rows, plan, locale, {
        measure: op ? t("analysisOp_" + op.operation) + (field ? " · " + field : "") : "",
        total: t("analysisTotal"), empty: t("analysisBlank"),
      })
      return { rows: report.rows, report }
    } catch (cause) { return { error: problem(cause), report: null } }
  }, [original, plan, planned, formats, valueMode, locale, t])
  const preview = useMemo<ReturnType<typeof prepare>>(() => view.rows && valueMode
    ? prepare(view.rows, !!plan.summary, target, choices, title, spanish, kind, dateColumns)
    : { error: view.error || (valueMode ? "errorInvalid" : "transferChoose") },
  [view, valueMode, plan.summary, target, choices, title, spanish, kind, dateColumns])
  function change() { setFailure(""); setDone(false) }
  function resetValues(next: TransferValues | "" = "") {
    setValues(next)
    if (!next || dateChoice) {
      setChoice(null)
      setChoices(new Map())
    }
    change()
  }
  const analysis = preview.analysis
  const computed = useMemo(() => {
    if (!analysis || !choice || plan.summary?.totals) return {}
    try {
      const result = study(analysis, choice)
      return { result, error: result.mode === "empty" ? "errorStudyEmpty" : undefined }
    } catch (cause) { return { error: problem(cause) } }
  }, [analysis, choice, plan.summary])
  async function download(mode: "primary" | "study" | "sav" = "primary") {
    if (active.current || !preview.file || computed.error) return
    if (mode === "sav" && !analysis) return
    if (mode === "study" && !(analysis && computed.result)) return
    active.current = true
    setBusy(true)
    onBusy(true)
    change()
    try {
      const result = mode === "sav"
        ? resultFile(statisticalSav(preview.rows, choices, dateColumns), title, "sav", false)
        : mode === "study" && analysis && computed.result
          ? resultFile(await studyWorkbook(analysis, computed.result, spanish), title, "xlsx", false)
          : await preview.file(computed.result?.commands ?? "")
      if (!current.current) return
      downloadCopy(result)
      setDone(true)
    } catch (cause) {
      if (current.current) setFailure(problem(cause))
    } finally {
      active.current = false
      if (current.current) { setBusy(false); onBusy(false) }
    }
  }
  const error = failure || preview.error || computed.error
  return <DialogContent className="studio-shell studio-transfer" showCloseButton={false} data-testid="studio-transfer"
    onKeyDown={event => {
      event.stopPropagation()
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") event.preventDefault()
    }}
    onPaste={event => event.stopPropagation()}
    onDrop={event => { event.preventDefault(); event.stopPropagation() }}
    onDragEnter={event => event.stopPropagation()} onDragOver={event => { event.stopPropagation(); event.preventDefault() }}>
    <div className="studio-head">
      <DialogTitle><FileOutput aria-hidden />{t("transfer")}</DialogTitle>
      <button type="button" aria-label={t("close")} className="studio-close" disabled={busy} onClick={dismiss}><X aria-hidden /></button>
    </div>
    <div className="transfer-window">
      <fieldset className="transfer-body" disabled={busy}>
        <DialogDescription className="studio-caption">{t(source.mode === "draft" ? "transferDraft" : "transferSheet")}</DialogDescription>
        <div className="transfer-settings">
          <label>{t("format")}
            <select data-testid="transfer-target" value={target}
              onChange={e => { setTarget(e.target.value as Target); setValues(""); change() }}>
              {(Object.keys(output) as Target[]).map(key => <option key={key} value={key}>{t(output[key][0])}</option>)}
            </select>
          </label>
          {source.mode === "sheet" && <label>{t("chartRange")}{source.sheet.name && " · " + source.sheet.name}
            <input value={range} maxLength={24} spellCheck={false} data-testid="transfer-range" autoComplete="off"
              onChange={event => { setRange(event.target.value); setPlan(emptyTablePlan()); resetValues() }} />
          </label>}
          <label>{t(target === "pptx" ? "transferChartName" : "name")}
            <input value={name} data-testid="transfer-name" onChange={e => { setName(e.target.value); change() }}
              maxLength={96} placeholder={t("transferFile")} />
          </label>
        </div>
        {choose && <div className="transfer-settings">
          <label>{t(dateChoice ? "transferDates" : "transferValues")}
            <select data-testid="transfer-values" aria-describedby={valueHint} value={valueMode}
              onChange={e => resetValues(e.target.value as TransferValues)}>
              <option disabled value="">{t("transferChoose")}</option>
              <option value="stored">{t(dateChoice ? "transferSerial" : "transferRaw")}</option>
              {allowIso && <option value="native">{t("transferNative")}</option>}
              {allowIso && <option value="iso">{t("transferIso")}</option>}
              {allowShown && <option value="shown">{t("transferDisplay")}</option>}
            </select>
          </label>
        </div>}
        {formats && <div id={valueHint} className="studio-caption" data-testid="transfer-values-info">
          {formats.dates > 0 && <p>{t("transferEpoch", { calendar: String(formats.calendar) })}</p>}
          {planned && <p>{t("transferPlanRaw")}</p>}
          {formats.unknown && <p>{t("transferUnknown")}</p>}
          {formats.rounded && <p>{t("transferRounded")}</p>}
          {dateChoice && !planned && <p>{t(!allowIso ? "transferMixed" : valueMode === "native" ? "transferNativeHelp"
            : valueMode === "iso" ? "transferIsoHelp" : "transferDateWays")}</p>}
          {!planned && formats.samples.length > 0 && <p>{t("transferExamples")}{" "}
            <bdi dir="ltr">{formats.samples.map(s => s.address + " · " + s.raw + " → " + s.text).join(" · ")}</bdi>
          </p>}
        </div>}
        <p className="studio-caption">{t(output[target][1])}</p>
        {original.rows && original.rows.length > 1 &&
          <StudioAnalysis rows={original.rows} plan={plan} update={next => {
            setPlan(next)
            resetValues()
          }} />}
        {view.report && <div className="analysis-info" tabIndex={-1} ref={previewAnchor} role="status" data-testid="analysis-info">
          <strong>{t("analysisKept", { kept: view.report.kept, input: view.report.input })}</strong>
          {view.report.duplicates > 0 && <span>{t("analysisDuplicates", { n: view.report.duplicates })}</span>}
          {view.report.ignored > 0 && <span>{t("analysisIgnored", { n: view.report.ignored })}</span>}
        </div>}
        {target === "pptx" && <ChartKind kind={kind} choose={next => { setKind(next); change() }} />}
        {preview.plot && <Plot data={preview.plot} />}
        {!valueMode && view.rows && <TableSample rows={view.rows} />}
        {preview.rows && <>
          <div className="transfer-count">{t("transferSize", { rows: preview.rows.length - 1, cols: preview.rows[0].length })}</div>
          {analysis && <StudioStatistics data={analysis} choice={choice} result={computed.result}
            grouped={!!plan.summary} totals={!!plan.summary?.totals}
            update={next => { setChoice(next); change() }} download={() => void download("study")} />}
          {analysis ? <VariableSample analysis={analysis} commands={computed.result?.commands ?? ""} onChange={(i, measure) => {
            setChoices(new Map(choices).set(i, measure))
            change()
          }} /> : preview.codes ? <CodeSample entries={preview.codes} /> : <TableSample rows={preview.rows} />}
        </>}
      </fieldset>
    </div>
    <div className="studio-bottom">
      {error ? <div role={error === "transferChoose" ? "status" : "alert"} className={error === "transferChoose" ? "studio-status" : "studio-error"}>{t(error)}
        {target === "sps" && choices.size > 0 &&
          <button type="button" onClick={() => { setChoices(new Map()); change() }}>{t("reset")}</button>}
      </div> : <div className="studio-status" role="status">
        {busy ? <><PensandoBars size={16} />{t("creating")}</> :
          done ? <><Check aria-hidden />{t("transferStored")}</> :
            view.report && preview.rows ?
              <button type="button" data-testid="analysis-show" className="analysis-show" onClick={() => {
                previewAnchor.current?.focus({ preventScroll: true })
                previewAnchor.current?.scrollIntoView({ behavior: "instant", block: "start" })
              }}><Eye aria-hidden />{t("analysisShow", { n: preview.rows.length - 1 })}</button> : t("local")}
      </div>}
      {analysis && <button type="button" data-testid="transfer-sav" onClick={() => void download("sav")}
        disabled={busy || !!computed.error}><Download aria-hidden />{t("download")} .sav</button>}
      <button type="button" className="studio-primary" data-testid="transfer-download" onClick={() => void download()}
        disabled={busy || !preview.file || !!computed.error}><Download aria-hidden />{t("download")} .{extensionFor(target)}</button>
    </div>
  </DialogContent>
}

export function StudioTransfer({ source, disabled }: { source: TransferSource; disabled?: boolean }) {
  const t = useTranslations("studio")
  const [open, setOpen] = useState(false)
  const busy = useRef(false)
  function show(next: boolean) { if (!busy.current) setOpen(next) }
  const grid = source.mode === "sheet"
  return <Dialog open={open} onOpenChange={show}>
    <DialogTrigger asChild>
      <button type="button" data-testid="transfer-open" aria-label={t("transfer")} title={t("transfer")}
        className={grid ? "sheet-chart-trigger" : "transfer-trigger"} disabled={disabled}>
        <FileOutput aria-hidden /><span>{t(grid ? "transferButton" : "transfer")}</span>
      </button>
    </DialogTrigger>
    {open && <TransferDialog source={source} dismiss={() => show(false)} onBusy={value => { busy.current = value }} />}
  </Dialog>
}

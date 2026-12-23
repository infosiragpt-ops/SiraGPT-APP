"use client"

import { useId, useMemo, useState } from "react"
import { ChartScatter, Download } from "lucide-react"
import { useLocale, useTranslations } from "next-intl"
import { scatter, type Dictionary, type Study, type StudyChoice } from "@/lib/documents/statistical-study"
import { studyView } from "@/lib/documents/statistical-report"
import "./studio-statistics.css"

interface AnalysisProps {
  data: Dictionary
  choice: StudyChoice | null
  result?: Study
  update: (choice: StudyChoice | null) => void
  download: () => void
  grouped: boolean
  totals: boolean
  fixedDictionary?: boolean
}

const shown = 40
const x = (ratio: number) => 8 + ratio * 404
const y = (ratio: number) => 180 - ratio * 172
const coordinate = (n: number) => n.toFixed(2)

function Scatterplot({ data, fit }: { data: Dictionary; fit: Extract<Study, { mode: "linear" }> }) {
  const t = useTranslations("studio")
  const clip = useId().replaceAll(":", "")
  const [point, setPoint] = useState(0)
  const plot = useMemo(() => scatter(data, fit), [data, fit])
  const dots = useMemo(() => plot?.points.map(p =>
    "M" + coordinate(x(p.x)) + " " + coordinate(y(p.y)) + "h0").join(""), [plot])
  if (!plot) return null
  const position = Math.min(point, plot.points.length - 1)
  const focus = plot.points[position]
  const selected = t("studyRow", { row: focus.index }) + " · X = " + focus.first + " · Y = " + focus.second
  const [first, second] = fit.columns.map(i => data.variables[i].label)
  function inspect(svg: SVGSVGElement, clientX: number, clientY: number) {
    const transform = svg.getScreenCTM()
    if (!plot || !transform) return
    const local = new DOMPoint(clientX, clientY).matrixTransform(transform.inverse())
    let minimum = Infinity, index = 0
    plot.points.forEach((p, i) => {
      const distance = (x(p.x) - local.x) ** 2 + (y(p.y) - local.y) ** 2
      if (distance < minimum) { minimum = distance; index = i }
    })
    setPoint(index)
  }
  return (
    <figure className="study-figure">
      <figcaption>{t("studyPlot")}</figcaption>
      <p>Y · <bdi>{second}</bdi> <span dir="ltr">[{fit.y.min}, {fit.y.max}]</span></p>
      <svg viewBox="0 0 420 188" role="img" aria-label={t("studyPlot")} data-testid="study-plot"
        onClick={e => inspect(e.currentTarget, e.clientX, e.clientY)}>
        <defs><clipPath id={clip}><rect x="8" y="8" width="404" height="172" /></clipPath></defs>
        {[0, .25, .5, .75, 1].map(v =>
          <g key={v} stroke="var(--studio-edge)" strokeWidth=".75">
            <line x1={x(v)} x2={x(v)} y1="8" y2="180" />
            <line y1={y(v)} y2={y(v)} x1="8" x2="412" />
          </g>)}
        <line x1="8" x2="412" y1={y(plot.start)} y2={y(plot.end)} clipPath={"url(#" + clip + ")"}
          stroke="currentColor" strokeDasharray="5 3" strokeWidth="1.2" opacity=".72" />
        <path d={dots} fill="none" stroke="var(--studio-blue)" strokeLinecap="round" strokeWidth="5.5" opacity=".8" />
        <circle cx={x(focus.x)} cy={y(focus.y)} r="6" stroke="var(--studio-blue)" fill="none" strokeWidth="2" />
      </svg>
      <p>X · <bdi>{first}</bdi> <span dir="ltr">[{fit.x.min}, {fit.x.max}]</span></p>
      <input type="range" min={0} max={plot.points.length - 1} value={position}
        aria-label={t("studyPoint")} aria-valuetext={selected} onChange={event => setPoint(Number(event.target.value))} />
      <output dir="ltr">{selected}</output>
      <p className="studio-caption">{t("studyChoose")}</p>
    </figure>
  )
}

function Results({ data, result, download, fixedDictionary }: Required<Pick<AnalysisProps, "data" | "result" | "download">> &
  Pick<AnalysisProps, "fixedDictionary">) {
  const t = useTranslations("studio")
  const locale = useLocale()
  const report = useMemo(() => studyView(data, result, locale.startsWith("es")), [locale, data, result])
  const fmt = new Intl.NumberFormat(locale, { maximumSignificantDigits: 7 })
  const precise = new Intl.NumberFormat(locale, { maximumSignificantDigits: 15 })
  const small = new Intl.NumberFormat(locale, { notation: "scientific", maximumSignificantDigits: 7 })
  function show(value: number | string | null) {
    if (value === null) return <span title={t("studyUndefined")} aria-label={t("studyUndefined")}>—</span>
    if (typeof value === "string") return <bdi>{value}</bdi>
    const magnitude = Math.abs(value)
    const format = magnitude >= 1e7 ? precise : magnitude && magnitude < 1e-5 ? small : fmt
    return <bdi dir="ltr" title={String(value)}>{format.format(value)}</bdi>
  }
  return (
    <div className="study-results" data-testid="study-results">
      <div className="study-summary" role="status">
        <h4>{report.title}</h4>
        <span>{t("studyCases", { valid: result.valid, omitted: result.omitted })}</span>
      </div>
      {report.metrics.length > 0 && <dl className="study-metrics">{report.metrics.map(([name, value]) => (
        <div key={name}><dt>{name}</dt><dd>{show(value)}</dd></div>
      ))}</dl>}
      {result.mode === "linear" && <Scatterplot key={result.columns.join("-")} data={data} fit={result} />}
      {result.mode === "groups" && <strong><bdi>{data.variables[result.numeric].label}</bdi></strong>}
      {report.rows.length > 0 && <div className="transfer-scroll" tabIndex={0} role="region" aria-label={report.title}>
        <table>
          <thead><tr>{report.headers.map((header, i) => <th key={i} scope="col"
            data-number={report.rows.some(row => typeof row[i] === "number")}><bdi>{header}</bdi></th>)}</tr></thead>
          <tbody>{report.rows.slice(0, shown).map((row, i) => <tr key={i}>{row.map((value, j) => (
            <td key={j} data-number={typeof value === "number"}>
              {show(value)}
              {result.mode === "frequencies" && j === 2 && <div className="study-bar" aria-hidden>
                <div style={{ width: String(value) + "%" }} />
              </div>}
            </td>
          ))}</tr>)}</tbody>
        </table>
      </div>}
      {report.rows.length > shown && <p>{t("studyPreview", { limit: shown, count: report.rows.length })}</p>}
      {report.notes.map(note => <p key={note}>{note}</p>)}
      {result.valid > 0 && <>
        {!fixedDictionary && <p>{t("studyLocal")}</p>}
        <div className="study-save">
          <button type="button" data-testid="study-workbook" onClick={download}><Download />{t("studyExcel")}</button>
          <p>{t(fixedDictionary ? "savStudyExcel" : "studyExcelInfo")}</p>
        </div>
      </>}
    </div>
  )
}

export function StudioStatistics({ data, choice, result, update, download, grouped, totals, fixedDictionary }: AnalysisProps) {
  const t = useTranslations("studio")
  const mode = !choice ? "data" : choice.second === undefined ? "one" : "two"
  const hasDates = data.variables.some(v => v.isDate)
  // Only compare a native date to another date. For all other levels
  // preserve the existing grouping and correlation choices.
  function partner(i: number, preferred?: number) {
    const allowed = (j: number) => j !== i && Boolean(data.variables[j]?.isDate) === Boolean(data.variables[i]?.isDate)
    return preferred !== undefined && preferred >= 0 && preferred < data.variables.length && allowed(preferred)
      ? preferred : data.variables.findIndex((_, index) => allowed(index))
  }
  const firstPair = data.variables.findIndex((_, i) => partner(i) >= 0)
  const names = data.variables.map((variable, i) => <option key={i} value={i}
    disabled={mode === "two" && partner(i) < 0}>{variable.name} · {variable.label}{variable.isDate ? " · SDATE10" : ""}</option>)
  return (
    <section className="studio-study" aria-label={t("studyMode")} data-testid="studio-study">
      <div className="transfer-settings">
        <label><span><ChartScatter />{t("studyMode")}</span>
          <select data-testid="study-mode" value={mode} disabled={totals} onChange={e => {
            const first = choice?.first ?? 0
            const next = e.currentTarget.value
            const paired = partner(first) >= 0 ? first : firstPair
            update(next === "data" ? null : next === "one" ? { first } : { first: paired, second: partner(paired) })
          }}>
            {!fixedDictionary && <option value="data">{t("studyNone")}</option>}
            <option value="one">{t("studyOne")}</option>
            <option value="two" disabled={firstPair < 0}>{t("studyTwo")}</option>
          </select>
        </label>
        {choice && <label>{t("studyFirst")}
          <select data-testid="study-first" value={choice.first} onChange={event => {
            const first = Number(event.currentTarget.value)
            const other = first === choice.second ? choice.first : choice.second
            update({ first, second: other === undefined ? undefined : partner(first, other) })
          }}>{names}</select>
        </label>}
        {choice?.second !== undefined && <label>{t("studySecond")}
          <select data-testid="study-second" value={choice.second} onChange={event => {
            const second = Number(event.currentTarget.value)
            update({ first: partner(second, second === choice.first ? choice.second : choice.first), second })
          }}>{names}</select>
        </label>}
      </div>
      {hasDates && <p className="studio-caption">{t("studyCalendar")}</p>}
      {!fixedDictionary && (grouped || choice) && <p className="studio-caption">{t(grouped ? "studyAggregated" : "studyAuto")}</p>}
      {result && <Results data={data} result={result} download={download} fixedDictionary={fixedDictionary} />}
    </section>
  )
}

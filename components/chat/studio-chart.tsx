"use client"

import { useEffect, useRef, useState } from "react"
import { useLocale, useTranslations } from "next-intl"
import { ChartColumn, ChartLine, Trash2, X } from "lucide-react"
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { chartData, seriesColors, suggestedRange, type ChartData } from "@/lib/documents/chart"
import { designReview, type Review } from "@/lib/documents/history"
import { DocumentProblem, type SheetChart, type TextBlock } from "@/lib/documents/model"
import type { PlotPreview } from "@/lib/documents/slide-plot-data"
import type { Sheet } from "@/lib/documents/sheet"

export function ChartKind({ kind, choose }: { kind: SheetChart["kind"]; choose: (kind: SheetChart["kind"]) => void }) {
  const t = useTranslations("studio")
  return <div role="group" aria-label={t("chartType")} className="studio-tabs">
    <button type="button" aria-pressed={kind === "column"} onClick={() => choose("column")}>
      <ChartColumn aria-hidden />{t("chartColumn")}</button>
    <button type="button" aria-pressed={kind === "line"} onClick={() => choose("line")}>
      <ChartLine aria-hidden />{t("chartLine")}</button>
  </div>
}

function Pie({ data }: { data: PlotPreview }) {
  const locale = useLocale()
  const series = data.series[0]
  const total = series.values.reduce((sum, value) => sum + value, 0)
  const percent = new Intl.NumberFormat(locale, { style: "percent", maximumSignificantDigits: 4 })
  const color = (i: number) => seriesColors[i] ?? `hsl(${Math.round(i * 137.5) % 360} 60% 41%)`
  const start = ((data.orientation?.firstSliceAngle ?? 0) - 90) * Math.PI / 180
  const point = (fraction: number) => {
    const angle = start + fraction * 2 * Math.PI
    return (100 + Math.cos(angle) * 96) + " " + (100 + Math.sin(angle) * 96)
  }
  let sum = 0
  return <>
    <svg viewBox="0 0 200 200" style={{ maxWidth: 200 }} role="img" aria-label={data.title} data-kind="pie">
      {series.values.map((value, i) => {
        if (value === 0) return null
        const from = point(sum / total)
        sum += value
        const tip = <title>{data.categories[i]} · {value.toLocaleString(locale, { maximumSignificantDigits: 15 })} · {percent.format(value / total)}</title>
        if (value === total) return <circle key={i} data-value={value} cx="100" cy="100" r="96" fill={color(i)}>{tip}</circle>
        const arc = "M100 100 L" + from + " A96 96 0 " + (value > total / 2 ? 1 : 0) + " 1 " + point(sum / total) + " Z"
        return <path key={i} data-value={value} fill={color(i)} d={arc}>{tip}</path>
      })}
    </svg>
    <ul aria-label={series.label} style={{ maxHeight: 160, overflowY: "auto" }}>
      {data.categories.map((category, i) => <li key={i}><i style={{ backgroundColor: color(i) }} />
        <span dir="auto">{category} · {percent.format(series.values[i] / total)}</span></li>)}
    </ul>
  </>
}

function HorizontalBars({ data, width, lo, hi }: { data: PlotPreview; width: number; lo: number; hi: number }) {
  const locale = useLocale()
  const left = Math.min(110, Math.round(width * .32)), right = width - 8
  const labelSize = Math.floor((left - 12) / 7)
  const band = Math.max(32, data.series.length * 10 + 8)
  const height = band * data.categories.length
  const bar = (band - 8) / data.series.length
  const x = (value: number) => left + (right - left) *
    (data.orientation?.reverseValues ? hi - value : value - lo) / (hi - lo)
  const tick = new Intl.NumberFormat(locale, { notation: "compact", maximumSignificantDigits: 3 })
  const ticks = lo < 0 && hi > 0 && Math.min(x(0) - left, right - x(0)) > 48 ? [lo, 0, hi] : [lo, hi]
  return <div style={{ maxHeight: 320, overflowY: "auto" }}>
    <svg viewBox={"0 0 " + width + " " + (height + 22)} role="img" aria-label={data.title} data-kind="bar">
      {ticks.map(n => <text key={n} x={x(n)} y={height + 17}
        textAnchor={n === 0 && ticks.length === 3 ? "middle" : x(n) < left + 1 ? "start" : "end"}>
        {Math.abs(n) > 0 && (Math.abs(n) < .001 || Math.abs(n) > 999999) ? n.toExponential(1) : tick.format(n)}
      </text>)}
      <line x1={x(0)} x2={x(0)} y1={0} y2={height} stroke="#9ca9bb" />
      {data.categories.map((label, i) => {
        // A standard PowerPoint category axis starts at the bottom.
        const index = data.orientation?.reverseCategories ? i : data.categories.length - 1 - i
        const name = Array.from(label)
        return <g key={i} transform={"translate(0 " + index * band + ")"}>
          <text x={left - 8} y={band / 2 + 4} textAnchor="end">
            {name.length > labelSize ? name.slice(0, labelSize - 1).join("") + "…" : label}
          </text>
          {data.series.map((s, j) => {
            const value = s.values[i]
            const row = data.orientation?.reverseCategories ? j : data.series.length - 1 - j
            return <rect key={j} data-value={value} fill={s.color} x={Math.min(x(value), x(0))}
              width={Math.abs(x(value) - x(0))} y={4 + row * bar} height={bar - 1}>
              <title>{label} · {s.label} · {value.toLocaleString(locale, { maximumSignificantDigits: 15 })}</title>
            </rect>
          })}
        </g>
      })}
    </svg>
  </div>
}

export function Plot({ data }: { data: PlotPreview }) {
  const t = useTranslations("studio")
  const locale = useLocale()
  const frame = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(480)
  useEffect(() => {
    if (!frame.current) return
    const resize = new ResizeObserver(([entry]) => {
      if (entry) setWidth(Math.max(220, Math.floor(entry.contentRect.width)))
    })
    resize.observe(frame.current)
    return () => resize.disconnect()
  }, [])
  const points = data.series.flatMap(s => s.values)
  const low = Math.min(0, ...points)
  const high = Math.max(0, ...points) || (low === 0 ? 1 : 0)
  // Rounded intervals keep the baseline explicit even for one small loss.
  const divisor = (high - low) / 5
  const magnitude = 10 ** Math.floor(Math.log10(divisor))
  const interval = ([1, 2, 2.5, 5, 10].find(n => n * magnitude >= divisor) ?? 10) * magnitude
  const bottom = Math.floor(low / interval)
  const top = Math.ceil(high / interval)
  const lo = bottom * interval, hi = top * interval
  const y = (n: number) => 12 + (hi - n) / (hi - lo) * 146
  const zero = y(0)
  const unit = (width - 64) / data.categories.length
  const x = (n: number) => 52 + unit * (n + 0.5)
  const bar = unit * .8 / data.series.length
  const tick = new Intl.NumberFormat(locale, { notation: "compact", maximumSignificantDigits: 3 })
  const labelSpan = Math.min(88, Math.max(...data.categories.map(s => s.length)) * 6.5 + 6)
  const step = Math.max(1, Math.ceil(labelSpan / unit))
  const labelSize = Math.min(18, Math.max(3, Math.floor((unit * step - 6) / 6.5)))
  const ticks = Array.from({ length: top - bottom + 1 }, (_, i) => (i + bottom) * interval)
  return <div ref={frame} className="studio-chart-plot">
    <h3 dir="auto">{data.title}</h3>
    {data.kind === "pie" ? <Pie data={data} /> :
      data.kind === "bar" ? <HorizontalBars data={data} width={width} lo={lo} hi={hi} /> :
    <svg viewBox={"0 0 " + width + " 185"} role="img" aria-label={data.title}>
      {ticks.map(n => <g key={n}>
        <text x="46" y={y(n) + 4} textAnchor="end">{Math.abs(n) > 0 && (Math.abs(n) < .001 || Math.abs(n) > 999999) ? n.toExponential(1) : tick.format(n)}</text>
        <line x1="52" x2={width - 12} y1={y(n)} y2={y(n)} stroke={n === 0 ? "#9ca9bb" : "#e5eaf1"} />
      </g>)}
      {data.categories.map((label, i) => i % step ? null :
        <text key={i} x={Math.max(54, Math.min(width - 33, x(i)))} y="179" textAnchor="middle">
          {label.length > labelSize ? Array.from(label).slice(0, labelSize - 1).join("") + "…" : label}
        </text>)}
      {data.series.map((s, j) => <g key={s.label} fill={s.color}>
        {data.kind === "line" && <polyline data-series={j} stroke={s.color} fill="none" strokeWidth="2"
          strokeLinejoin="round" points={s.values.map((value, i) => x(i) + "," + y(value)).join(" ")} />}
        {s.values.map((value, i) => {
          const tip = <title>{data.categories[i]} · {s.label} · {value.toLocaleString(locale, { maximumSignificantDigits: 15 })}</title>
          return data.kind === "line" ?
            <circle key={i} data-value={value} cx={x(i)} cy={y(value)} r={unit < 12 ? 1 : 3}>{tip}</circle> :
            <rect key={i} data-value={value} x={x(i) - unit * .4 + j * bar} width={bar}
              y={Math.min(y(value), zero)} height={Math.abs(y(value) - zero)}>{tip}</rect>
        })}
      </g>)}
    </svg>}
    {data.kind !== "pie" && <ul>{data.series.map(s => <li key={s.label}><i style={{ backgroundColor: s.color }} />{s.label}</li>)}</ul>}
    <details>
      <summary>{t("chartShowValues", { count: data.categories.length })}</summary>
      <div><table>
        <thead><tr><th scope="col">{t("chartCategory")}</th>{data.series.map(s => <th scope="col" key={s.label}>{s.label}</th>)}</tr></thead>
        <tbody>{data.categories.map((category, i) => <tr key={i}>
          <th scope="row">{category}</th>{data.series.map(s => <td key={s.label}>{s.values[i]}</td>)}
        </tr>)}</tbody>
      </table></div>
    </details>
  </div>
}

export function StudioChart({ sheet, sheets, blocks, review, disabled, onChange }: {
  sheet: Sheet
  sheets: ReadonlyMap<string, Sheet>
  blocks: readonly TextBlock[]
  review: Review
  disabled: boolean
  onChange: (state: Review) => void
}) {
  const t = useTranslations("studio")
  const active = review.design.chart
  const [draft, setDraft] = useState<SheetChart>()
  const heading = active ? t("chartEditing") : t("chartTool")
  function open(value: boolean) {
    setDraft(value ? active || { title: t("chartDefault"), kind: "column", sheet: sheet.name, range: suggestedRange(sheet) } : undefined)
  }
  function commit(chart?: SheetChart) {
    if (!chart || !active || chart.kind !== active.kind || chart.title !== active.title ||
      chart.range !== active.range || chart.sheet !== active.sheet) {
      onChange(designReview(review, { ...review.design, chart }))
    }
    open(false)
  }
  let data: ChartData | undefined
  let error = ""
  if (draft) {
    try { data = chartData(blocks, review.value, review.design.formulaCells, draft, sheets) }
    catch (cause) {
      error = cause instanceof DocumentProblem ? "error" + cause.code[0].toUpperCase() + cause.code.slice(1) : "errorInvalid"
    }
  }
  return <Dialog open={!!draft} onOpenChange={open}>
    <DialogTrigger asChild>
      <button type="button" data-testid="open-chart" className="sheet-chart-trigger" disabled={disabled}
        aria-pressed={!!active} title={heading} aria-label={heading}>
        {active?.kind === "line" ? <ChartLine aria-hidden /> : <ChartColumn aria-hidden />}<span>{t("chartTool")}</span>
      </button>
    </DialogTrigger>
    {draft && <DialogContent className="studio-shell studio-chart-dialog" showCloseButton={false} data-testid="studio-chart"
      onKeyDown={event => {
        event.stopPropagation()
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") event.preventDefault()
      }}
      onPaste={event => event.stopPropagation()}
      onDrop={event => { event.preventDefault(); event.stopPropagation() }}
      onDragEnter={event => event.stopPropagation()} onDragOver={event => { event.stopPropagation(); event.preventDefault() }}>
      <div className="studio-head">
        <DialogTitle><ChartColumn aria-hidden />{heading}</DialogTitle>
        <button type="button" aria-label={t("close")} className="studio-close" onClick={() => open(false)}><X aria-hidden /></button>
      </div>
      <div className="studio-chart-body">
        <DialogDescription className="studio-caption">{t("chartIntro")}</DialogDescription>
        <div className="studio-chart-options">
          <label>{t("chartTitle")}
            <input value={draft.title} maxLength={100} onChange={e => setDraft({ ...draft, title: e.currentTarget.value })} />
          </label>
          <ChartKind kind={draft.kind} choose={kind => setDraft({ ...draft, kind })} />
        </div>
        <div className="studio-chart-options">
          <label>{t("sheetName")}
            <select value={draft.sheet} onChange={e => {
              const next = sheets.get(e.currentTarget.value)!
              setDraft({ ...draft, sheet: next.name, range: suggestedRange(next) })
            }}>{Array.from(sheets.keys(), name => <option key={name} value={name}>{name}</option>)}</select>
          </label>
          <label>{t("chartRange")}
            <input value={draft.range} spellCheck={false} maxLength={24} autoComplete="off" placeholder="A1:C5"
              onChange={e => setDraft({ ...draft, range: e.currentTarget.value })} />
          </label>
        </div>
        {data ? <Plot data={data} /> : <p className="studio-error" role="alert">{t(error)}</p>}
      </div>
      <div className="studio-bottom">
        {active && <button type="button" className="studio-chart-remove" data-testid="chart-remove" aria-label={t("chartRemove")} title={t("chartRemove")}
          onClick={() => commit()}><Trash2 aria-hidden /><span>{t("chartRemove")}</span></button>}
        <button type="button" onClick={() => open(false)}>{t("chartCancel")}</button>
        <button type="button" className="studio-primary" data-testid="chart-apply" disabled={!data}
          onClick={() => { if (data) commit({ ...draft, title: data.title, range: data.range }) }}>
          {t(active ? "chartSave" : "chartCreate")}
        </button>
      </div>
    </DialogContent>}
  </Dialog>
}

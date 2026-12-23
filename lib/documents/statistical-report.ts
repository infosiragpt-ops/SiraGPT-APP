import { calendarDay, DAY_SECONDS } from "./statistical-dates"
import type { Dictionary, Study } from "./statistical-study"

type Cell = string | number | null
type Sample = Extract<Study, { mode: "scale" }>["sample"]

function labels(es: boolean) {
  return es ? {
    calendar: "Período observado", interval: "Diferencias en días", day: "Fecha", gap: "Segunda fecha menos primera (días)",
    firstDay: "Fecha inicial", lastDay: "Fecha final", days: "Días transcurridos",
    scale: "Resumen de escala", frequencies: "Frecuencias", groups: "Comparación por grupos",
    cross: "Tabla cruzada", linear: "Correlación y ajuste lineal", empty: "Sin observaciones completas",
    test: "Análisis", summary: "Resumen", detail: "Resultados", cases: "Casos", dictionary: "Diccionario",
    metric: "Medida", value: "Valor", variable: "Variable", count: "N", mean: "Media", median: "Mediana",
    min: "Mínimo", max: "Máximo", sd: "Desv. estándar muestral", percent: "% válido",
    observed: "Observados", expected: "Esperados", rowPercent: "% fila", columnPercent: "% columna",
    rowTotal: "N fila", columnTotal: "N columna", valid: "Casos incluidos", omitted: "Casos excluidos",
    level: "Medición", nominal: "Nominal", continuous: "Escala", code: "Código", category: "Categoría",
    sps: "Nombre SPSS", row: "Caso", status: "Estado", included: "Incluido", excluded: "Excluido",
    comment: "Nota", r: "r de Pearson", r2: "R²", slope: "Pendiente", intercept: "Intercepto",
    chi: "χ² de Pearson", df: "Grados de libertad", v: "V de Cramér", small: "Celdas con esperado < 5",
    sparsity: "Hay frecuencias esperadas menores que 5. Interpreta la tabla con cautela.",
    association: "Ajuste de Y a partir de X con intercepto. La asociación por sí sola no demuestra causalidad.",
    incomplete: "Se excluyen las filas que tengan algún vacío en las variables seleccionadas.",
    insufficient: "El cálculo necesita más observaciones o variación. Las medidas indefinidas quedan vacías.",
    smallSample: "Con solo dos pares, la recta es descriptiva. No hay grados de libertad residuales.",
  } : {
    calendar: "Observed period", interval: "Differences in days", day: "Date", gap: "Second date minus first (days)",
    firstDay: "First day", lastDay: "Last day", days: "Days elapsed",
    scale: "Scale summary", frequencies: "Frequencies", groups: "Comparison by group",
    cross: "Crosstab", linear: "Correlation and linear fit", empty: "No complete observations",
    test: "Analysis", summary: "Summary", detail: "Results", cases: "Cases", dictionary: "Dictionary",
    metric: "Measure", value: "Value", variable: "Variable", count: "N", mean: "Mean", median: "Median",
    min: "Minimum", max: "Maximum", sd: "Sample standard deviation", percent: "% valid",
    observed: "Observed", expected: "Expected", rowPercent: "Row %", columnPercent: "Column %",
    rowTotal: "Row N", columnTotal: "Column N", valid: "Included cases", omitted: "Excluded cases",
    level: "Measurement", nominal: "Nominal", continuous: "Scale", code: "Code", category: "Category",
    sps: "SPSS name", row: "Case", status: "Status", included: "Included", excluded: "Excluded",
    comment: "Note", r: "Pearson r", r2: "R²", slope: "Slope", intercept: "Intercept",
    chi: "Pearson χ²", df: "Degrees of freedom", v: "Cramér’s V", small: "Cells with expected count < 5",
    sparsity: "Some expected counts are below 5. Interpret this table with caution.",
    association: "Fit of Y on X with an intercept. Association alone does not establish causation.",
    incomplete: "Rows missing any selected value are excluded.",
    insufficient: "More observations or variation are needed. Undefined measures are left blank.",
    smallSample: "With just two pairs the line is descriptive. There are no residual degrees of freedom.",
  }
}

export function studyView(data: Dictionary, study: Study, es: boolean) {
  const l = labels(es)
  const fields = (["count", "mean", "median", "sd", "min", "max"] as const)
  const notes: string[] = []
  const metrics: [string, number | null][] = []
  const selected = study.columns.map(i => data.variables[i].label)
  const title = l[study.mode]
  let headers: string[] = []
  let rows: Cell[][] = []
  if (study.omitted) notes.push(l.incomplete)
  switch (study.mode) {
    case "empty": break
    case "calendar":
      headers = [l.metric, selected[0]]
      rows = [[l.firstDay, study.firstDay], [l.lastDay, study.lastDay], [l.days, study.days]]
      break
    case "interval":
      headers = [l.metric, l.gap]
      rows = fields.map(key => [l[key], study.sample[key]])
      break
    case "scale":
    case "linear": {
      const series: Sample[] = study.mode === "scale" ? [study.sample] : [study.x, study.y]
      headers = [l.metric, ...selected]
      rows = fields.map(key => [l[key], ...series.map(sample => sample[key])])
      if (study.mode === "linear") {
        metrics.push([l.r, study.r], [l.r2, study.r2], [l.slope, study.slope], [l.intercept, study.intercept])
        if (study.r != null) notes.push(l.association)
        if (study.r != null && study.valid === 2) notes.push(l.smallSample)
      }
      break
    }
    case "frequencies":
      headers = [selected[0], l.count, l.percent]
      rows = study.frequencies.map(row => [row.category, row.count, row.percent])
      break
    case "groups":
      headers = [data.variables[study.group].label, ...fields.map(k => l[k])]
      rows = study.groups.map(row => [row.category, ...fields.map(key => row[key])])
      break
    case "cross":
      headers = [...selected, l.observed, l.expected, l.rowPercent, l.columnPercent, l.rowTotal, l.columnTotal]
      rows = study.cells.map(r => [r.row, r.column, r.count, r.expected, r.rowPercent, r.columnPercent, r.rowTotal, r.columnTotal])
      metrics.push([l.chi, study.chi2], [l.df, study.df], [l.v, study.cramer], [l.small, study.smallExpected])
      if (study.smallExpected) notes.push(l.sparsity)
  }
  if (metrics.some(([, value]) => value === null) || rows.some(row => row.includes(null))) notes.push(l.insufficient)
  return { title, metrics, notes, headers, rows, selected }
}

// Only the selected variables enter the workbook. This is a snapshot, with
// the results as numbers and category labels as literal strings.
export function studySheets(data: Dictionary, study: Study, es: boolean) {
  const l = labels(es)
  const { title, notes, metrics, rows, headers, selected } = studyView(data, study, es)
  const variables = study.columns.map(i => data.variables[i])
  const summary: Cell[][] = [
    [l.metric, l.value], [l.test, title],
    ...selected.map((label, i) => [study.mode === "linear" ? (i === 0 ? "X" : "Y") : l.variable + " " + (i + 1), label]),
    [l.valid, study.valid], [l.omitted, study.omitted], ...metrics,
    ...notes.map(message => [l.comment, message]),
  ]
  const dictionary: Cell[][] = [[l.sps, l.variable, l.level, l.code, l.category]]
  for (const v of variables) {
    const prefix = [v.name, v.label, v.isDate ? l.day : v.measure === "scale" ? l.continuous : l.nominal]
    if (v.categories.length) v.categories.forEach((category, i) => dictionary.push([...prefix, i + 1, category]))
    else dictionary.push([...prefix, null, null])
  }
  const cases = data.cases.map((row, i) => {
    const values = study.columns.map(column => {
      const raw = row[column]
      if (raw === ".") return null
      const v = data.variables[column]
      if (v.isDate) return calendarDay(Number(raw))
      return v.measure === "scale" ? Number(raw) : v.categories[Number(raw) - 1]
    })
    const excluded = values.includes(null)
    if (study.mode === "interval") {
      const [start, end] = study.columns
      values.push(excluded ? null : (Number(row[end]) - Number(row[start])) / DAY_SECONDS)
    }
    return [i + 1, excluded ? l.excluded : l.included, ...values]
  })
  return [
    { name: l.summary, rows: summary },
    ...(headers.length ? [{ name: l.detail, rows: [headers, ...rows] }] : []),
    { name: l.cases, rows: [[l.row, l.status, ...variables.map(v => v.name + " · " + v.label),
      ...(study.mode === "interval" ? [l.gap] : [])], ...cases] },
    { name: l.dictionary, rows: dictionary },
  ]
}

export async function studyWorkbook(data: Dictionary, study: Study, es: boolean) {
  const { createXlsxSheets } = await import("@/lib/xlsx-client")
  return createXlsxSheets(studySheets(data, study, es), { filterHeader: true, wrapText: true })
}

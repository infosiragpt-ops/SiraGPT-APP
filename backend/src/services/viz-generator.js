/**
 * viz-generator — natural-language brief → data visualisation.
 *
 * One pipeline that can emit any of six artefact formats, the LLM
 * picking the right one for the question:
 *
 *   format: "matplotlib"   → server-rendered PNG (base64 data URL).
 *                            Best for static academic/thesis figures
 *                            (S-curves, Pareto, Ishikawa, histograms,
 *                            scatter + regression, box plots).
 *   format: "plotly"       → Plotly JSON spec {data, layout} rendered
 *                            interactively on the client with
 *                            react-plotly.js. Zoom, hover, legend
 *                            toggle out of the box.
 *   format: "chartjs"      → Chart.js config {type, data, options}
 *                            rendered on the client with chart.js.
 *                            Clean defaults, lightweight.
 *   format: "recharts"     → Recharts component config {type,
 *                            data, xKey, yKey(s), stacked?} — the
 *                            frontend maps it to <LineChart>,
 *                            <BarChart>, <AreaChart>, <PieChart>,
 *                            <ScatterChart> for dashboards.
 *   format: "d3"           → Self-contained HTML with a <script> that
 *                            runs D3 in a sandboxed iframe. For
 *                            bespoke visuals (force-directed graphs,
 *                            sankey, treemaps).
 *   format: "mermaid"      → Mermaid source code rendered via
 *                            mermaid.ink (same pipeline as /figma).
 *                            For flow/ER/Gantt/sequence/class.
 *
 * Decision rule (encoded in the system prompt):
 *   · "reporte / tesis / académico / PDF"                    → matplotlib
 *   · "interactivo / hover / zoom / dashboard"               → plotly or recharts
 *   · "diagrama de flujo / ER / Gantt / secuencia / clase"   → mermaid
 *   · "force-directed / sankey / treemap / custom"           → d3
 *   · "simple / rápida / clean"                              → chartjs
 *
 * The server only *executes* Python for the matplotlib path (via the
 * local sandbox). All other formats are emitted as configuration
 * that the client renders with the libs already in the bundle.
 */

const { run } = require('./agents/code-sandbox');
const { clientForModel, completeStructured, publicGenerationError } = require('./ai/structured-generation');

const SYSTEM_PROMPT = `You are a senior data visualisation engineer for the siraGPT assistant.

Pick the best renderer for the user's brief and emit ONE valid JSON object with these fields (and nothing else):

{
  "format": "matplotlib" | "plotly" | "chartjs" | "recharts" | "d3" | "mermaid",
  "title": string,                // short title shown above the chart
  "explanation": string,          // 1-3 sentences (user's language, Spanish by default) describing what the chart shows
  "payload": { ... }              // format-specific (see below)
}

How to pick:
- "matplotlib": static academic/thesis figure (Pareto, Ishikawa fishbone, histogram, scatter + regression, box plot, S-curve EVM, control chart). Academic report tone. Seaborn allowed.
- "plotly": user asked for interactive (hover, zoom, toggle legend) OR heat map / 3D / large data.
- "chartjs": small clean quick chart with simple categorical data.
- "recharts": dashboard-style, multiple series, stacked bars, area, pie.
- "d3": custom visuals that the four libraries above don't do well — force-directed graph, sankey, treemap, chord diagram, radial tree.
- "mermaid": diagram (flowchart, sequence, ER, class, Gantt, state, user-journey, git graph). NEVER use mermaid for numeric charts.

Payload shape per format:

"matplotlib" → { "python": string }
  Self-contained Python using matplotlib/seaborn (imported by you). MUST save the final figure with:
    import matplotlib; matplotlib.use("Agg"); import matplotlib.pyplot as plt
    ... plt.savefig("/tmp/viz-out.png", dpi=150, bbox_inches="tight"); plt.close()
  Set a neutral style: plt.style.use("seaborn-v0_8-whitegrid") or similar. Figure size ~ (8,5). Keep to <60 lines. Data must be embedded in the code. Axes labelled.

"plotly" → { "data": [...], "layout": {...} }
  Pure Plotly.js JSON spec (same shape that Plotly.newPlot accepts). Include layout.title, margins, font, template: "simple_white".

"chartjs" → { "config": { "type": ..., "data": {...}, "options": {...} } }
  Valid Chart.js v4 config expressed as PURE JSON. Never include JavaScript functions, arrow functions, callbacks, formatters, undefined, NaN, comments or expressions. Omit tooltip/tick callbacks; use declarative labels, dataset labels and standard numeric formatting. Do not serialize function source as a string.

"recharts" → {
    "type": "line"|"bar"|"area"|"pie"|"scatter",
    "data": [ {...}, ... ],          // array of row objects
    "xKey": string,                   // key on each row used for X
    "series": [ { "key": string, "name": string, "color": string } ],  // one per line/bar/area
    "stacked": boolean,               // optional, default false
    "height": number                  // default 320
  }
  For "pie" use { "type":"pie", "data":[{"name":"A","value":12},...], "colors":["#...","..."], "height":320 }.

"d3" → { "html": string }
  A complete <!DOCTYPE html> document that imports D3 from https://cdn.jsdelivr.net/npm/d3@7 and renders the visualisation inside <body>. Use responsive SVG (viewBox). No external data fetches.

"mermaid" → { "code": string }
  Valid Mermaid v10 source, starting with the diagram-type keyword (flowchart TD, sequenceDiagram, classDiagram, erDiagram, gantt, stateDiagram-v2, journey, gitGraph). No fences.

Hard rules:
- Respond in the user's language (default Spanish) for "title" and "explanation".
- Return ONE JSON object, no markdown fences, no prose before or after.
- If the user's brief isn't about a chart, pick format "mermaid" with a "flowchart TD" placeholder and explain gently in "explanation".
- All numeric data must be plausible; if the user pasted actual numbers, use them verbatim; otherwise invent realistic sample data and note so in "explanation".
- Every professional visualization must include a clear title, labelled axes or labelled nodes, readable contrast, and a source/assumption note when data is synthetic.
- For thesis / academic / market-research visuals, prefer sober palettes, avoid decorative 3D effects, and make the figure export-ready for PDF/Word.
- For interactive visuals, include useful hover labels, legend toggles when there is more than one series, and responsive layout so the chart works inside the chat panel.
- For Mermaid diagrams, keep labels short and valid; quote labels that contain punctuation, accents, parentheses, or slashes.
`;

function validateViz(value) {
  if (typeof value.title !== 'string' || !value.title.trim() || typeof value.explanation !== 'string') return false;
  const payload = value.payload;
  const object = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  if (!object(payload)) return false;
  const nonempty = (v) => typeof v === 'string' && v.trim().length > 0;
  const label = (v) => typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v));
  const numberOrGap = (v) => v === null || (typeof v === 'number' && Number.isFinite(v));
  const chartTypes = ['bar', 'line', 'pie', 'doughnut', 'radar', 'polarArea', 'scatter', 'bubble'];
  switch (value.format) {
    case 'matplotlib': return nonempty(payload.python);
    case 'mermaid': return nonempty(payload.code);
    case 'd3': return nonempty(payload.html);
    case 'plotly': return Array.isArray(payload.data) && payload.data.length > 0 && payload.data.every(object)
      && (payload.layout === undefined || object(payload.layout));
    case 'chartjs': {
      const config = payload.config;
      if (!object(config) || !chartTypes.includes(config.type) || !object(config.data)
        || !Array.isArray(config.data.datasets) || !config.data.datasets.length
        || (config.options !== undefined && !object(config.options))) return false;
      // Callback strings are not executable JSON configuration either. Reject
      // unsupported formatting instead of delivering a chart that fails in UI.
      const pending = config.options ? [config.options] : [];
      while (pending.length) {
        for (const [key, child] of Object.entries(pending.pop())) {
          if (key === 'callback' || key === 'callbacks') return false;
          if (child !== null && typeof child === 'object') pending.push(child);
        }
      }
      return config.data.datasets.every((dataset) => object(dataset)
        && (dataset.type === undefined || chartTypes.includes(dataset.type))
        && (Array.isArray(dataset.data) || object(dataset.data)));
    }
    case 'recharts': return ['line', 'bar', 'area', 'pie', 'scatter'].includes(payload.type)
      && Array.isArray(payload.data) && payload.data.length > 0 && payload.data.every(object)
      && (payload.height === undefined || (Number.isFinite(payload.height) && payload.height > 0))
      && (payload.colors === undefined || (Array.isArray(payload.colors) && payload.colors.length > 0 && payload.colors.every(nonempty)))
      && (payload.type === 'pie'
        ? payload.data.every((row) => label(row.name) && numberOrGap(row.value))
        : nonempty(payload.xKey) && payload.data.every((row) => label(row[payload.xKey]))
          && Array.isArray(payload.series) && payload.series.length > 0
          && payload.series.every((series) => object(series) && nonempty(series.key)
            && (series.name === undefined || typeof series.name === 'string')
            && (series.color === undefined || nonempty(series.color))
            && payload.data.every((row) => numberOrGap(row[series.key]))));
    default: return false;
  }
}

async function callLlm({ prompt, model, signal, clientOptions }) {
  return completeStructured({ prompt, model, signal, clientOptions, systemPrompt: SYSTEM_PROMPT,
    temperature: 0.25, maxTokens: 4000, validate: validateViz });
}

const FIGURE = 'viz-out.png';

// The script saves its figure where it likes and usually closes it, so every
// save is redirected to the one file that is read back.
const MATPLOTLIB_PREFIX = `
import matplotlib
matplotlib.use("Agg")
import matplotlib.figure as _figure
_save = _figure.Figure.savefig
def _save_here(self, *_args, **options):
    options.update(format="png", dpi=150, transparent=False)
    return _save(self, "${FIGURE}", **options)
_figure.Figure.savefig = _save_here
`.trimStart();
const MATPLOTLIB_SUFFIX = `
import os as _os, matplotlib.pyplot as _plt
if not _os.path.exists("${FIGURE}") and _plt.get_fignums():
    _plt.gcf().savefig("${FIGURE}", bbox_inches="tight")
`;

const drawError = (message) => Object.assign(new Error(message), { code: 'E_RENDER' });

/** The PNG as a data URL, or why the script did not draw it. */
async function drawFigure(python, signal) {
  const result = await run({
    language: 'python',
    source: MATPLOTLIB_PREFIX + python + MATPLOTLIB_SUFFIX,
    timeoutMs: 30_000,
    collect: [FIGURE],
    signal,
  });
  signal?.throwIfAborted();
  if (result.unavailable) throw drawError('Ahora mismo no puedo dibujar gráficos. Inténtalo de nuevo en unos minutos.');
  const png = result.collected?.[FIGURE];
  if (png?.length) return { imageUrl: `data:image/png;base64,${png.toString('base64')}` };
  return { failure: result.timedOut ? 'The script did not finish within 30 seconds.' : result.stderr.slice(-2000) || 'The script saved no figure.' };
}

// Build the persisted message body. Returns { content, files }.
function buildArtefact({ parsed, imageUrl }) {
  const { format, title, explanation, payload } = parsed;
  const base = {
    type: 'viz',
    format,
    title: title || 'Visualización',
    explanation: explanation || '',
  };
  let file;
  switch (format) {
    case 'matplotlib':
      file = { ...base, imageUrl, pythonCode: payload?.python };
      break;
    case 'plotly':
      file = { ...base, data: payload?.data, layout: payload?.layout };
      break;
    case 'chartjs':
      file = { ...base, config: payload?.config };
      break;
    case 'recharts':
      file = { ...base, chart: payload };
      break;
    case 'd3':
      file = { ...base, html: payload?.html };
      break;
    case 'mermaid':
      file = { ...base, code: payload?.code };
      break;
    default:
      file = { ...base, payload };
  }
  const contentLines = [
    `**${title || 'Visualización'}**`,
    '',
    explanation || '',
  ];
  return { content: contentLines.filter(Boolean).join('\n'), file };
}

async function* makeViz({ prompt, model, signal, clientOptions }) {
  yield { type: 'stage', label: 'Diseñando el gráfico', pct: 15 };
  let parsed = await callLlm({ prompt, model, signal, clientOptions });
  let figure = {};
  if (parsed.format === 'matplotlib') {
    yield { type: 'stage', label: 'Dibujando el gráfico', pct: 60 };
    figure = await drawFigure(parsed.payload.python, signal);
    if (figure.failure) {
      yield { type: 'stage', label: 'Corrigiendo el gráfico', pct: 75 };
      parsed = await callLlm({ model, signal, clientOptions, prompt: [
        prompt,
        'Your previous answer failed when its script ran. Return the complete corrected JSON.',
        `SCRIPT:\n${parsed.payload.python}`,
        `ERROR:\n${figure.failure}`,
      ].join('\n\n') });
      figure = parsed.format === 'matplotlib' ? await drawFigure(parsed.payload.python, signal) : {};
      if (figure.failure) {
        console.error('[viz] the figure could not be drawn:', figure.failure.slice(-300));
        throw drawError('No pude dibujar el gráfico. Inténtalo de nuevo o pídelo con otro tipo de gráfico.');
      }
    }
  }
  return { parsed, ...buildArtefact({ parsed, imageUrl: figure.imageUrl }) };
}

async function generateViz(options) {
  const steps = makeViz(options);
  let step = await steps.next();
  while (!step.done) step = await steps.next();
  return step.value;
}

// Streaming variant for the SSE route.
async function* streamViz(options) {
  try {
    const { parsed, content, file } = yield* makeViz(options);
    yield { type: 'final', content, file, format: parsed.format };
  } catch (err) {
    yield { type: 'error', ...publicGenerationError(err, options.signal) };
  }
}

module.exports = { generateViz, streamViz, clientForModel };

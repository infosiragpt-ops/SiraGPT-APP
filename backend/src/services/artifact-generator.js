/**
 * artifact-generator — natural-language brief → self-contained React
 * JSX component that runs live in the chat inside a sandboxed iframe.
 *
 * This is what ChatGPT/Claude call "interactive artifacts":
 *   · Calculadora de Cronbach's alpha donde el usuario pega Likert.
 *   · Simulador SMED con inputs de tiempos internos / externos.
 *   · Quiz con preguntas embebidas.
 *   · Dashboard de progreso de tesis con filtros.
 *   · Visualizador S-curve EVM que recalcula al cambiar inputs.
 *   · Editor APA 7 con validación en tiempo real.
 *   · Mapa interactivo con zonas clickeables.
 *
 * The LLM emits ONLY the JSX component body. The client wraps it in a
 * HTML shell that loads React 18 + Babel standalone + a curated set
 * of CDN libraries (recharts, lucide, lodash, d3, mathjs, plotly,
 * papaparse, sheetjs, three.js) plus a small async window.storage API,
 * and mounts the component inside an
 * iframe sandbox="allow-scripts" (no allow-same-origin — the
 * artifact cannot reach the parent's cookies / localStorage / DOM).
 */

const { completeStructured } = require('./ai/structured-generation');

const SYSTEM_PROMPT = `You are a senior frontend engineer producing interactive React ARTIFACTS for the siraGPT chat.

Return ONE JSON object (no fences, no prose, no markdown):

{
  "title": string,          // short title shown above the artefact (user's language, default Spanish)
  "explanation": string,    // 1-3 short sentences telling the user what the component does
  "jsx": string             // JSX source for the root component. See rules below.
}

How the sandbox runs your code (DO NOT try to change this):
- Your JSX is inserted inside an HTML document as:
    <script type="text/babel" data-presets="env,react">
      {YOUR JSX}
      ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(App));
    </script>
  So the final snippet MUST define \`const App = () => { ... }\` (or function App). Do NOT call createRoot yourself — the shell does it.
- Available GLOBALS (no imports — they are on window):
    React, ReactDOM, (hooks: React.useState, React.useEffect, React.useMemo, React.useRef, React.useCallback, React.useReducer)
    Recharts (window.Recharts → { LineChart, BarChart, AreaChart, PieChart, Pie, Cell, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer, Line, Bar, Area, ScatterChart, Scatter })
    lucide (window.lucide → icons as functions, but prefer inline SVG to avoid version mismatch)
    _ (lodash)
    d3
    math (mathjs)
    Plotly
    Papa (papaparse)
    XLSX (sheetjs)
    THREE (three.js)
    storage: async key-value API scoped to this artifact:
      await storage.get(key, fallbackValue)
      await storage.set(key, jsonSerializableValue)
      await storage.delete(key)
      await storage.list()
- Tailwind CSS is loaded via CDN → use utility classes freely. Prefer neutral palette, generous spacing, rounded-xl cards.
- NO external network calls (fetch / XHR) — the iframe has no network-origin trust.
- NO imports / requires. No bundler. You write one JSX block that the Babel-standalone transpiler accepts.
- Make it responsive, accessible (aria-label on inputs), and keyboard-usable.

UX rules:
- Title at the top (<h2 class="text-xl font-semibold">).
- Primary CTA is a single visually dominant button when applicable; secondary actions are subtle.
- When the component computes something, show the result in a large, legible card — preferably with a short explanation of what was computed.
- For quizzes: track score, show feedback per question, final score screen at the end.
- For calculators: live recompute on input change (no Submit button needed).
- For professional dashboards/tools, include empty-state handling, validation messages, reset/export controls when useful, and concise helper text so the user understands what to paste or change.
- If using storage, load saved state on mount and persist only small JSON-safe values. Never store secrets or API keys.
- If using THREE, dispose geometries/materials/renderers in cleanup and keep the scene lightweight enough to run inside an iframe.

Typical patterns for common asks:
- "Calculadora de Cronbach's alpha" → textarea where user pastes rows of numbers (comma / tab separated), parse with papaparse, compute alpha = (k/(k-1)) * (1 - sum(var_i)/var_total), show in a card.
- "Quiz con N preguntas" → array-of-questions embedded in the code, step through them, track answers.
- "Simulador SMED" → inputs for internal/external times, compute reduction pct, show a before/after bar.
- "Dashboard de tesis" → static data embedded, Recharts LineChart + stat cards.
- "Tracker de tesis persistente" → use storage.get/set in useEffect to remember chapter/progress between reloads.
- "Animación 3D" → use THREE with a requestAnimationFrame loop, cleanup in useEffect, and keep geometry lightweight.

Return exactly ONE JSON object with the three fields. The jsx field must be a JSON-escaped string (newlines as \\n). Keep jsx under 250 lines.`;

/** Something the page can open: it draws the component named App. */
const validateArtifact = ({ title, explanation, jsx }) => typeof title === 'string' && Boolean(title.trim())
  && (explanation === undefined || typeof explanation === 'string')
  && typeof jsx === 'string' && /\b(?:const|let|var|function|class)\s+App\b/.test(jsx);

async function generateArtifact({ prompt, model, signal, clientOptions }) {
  const { title, explanation = '', jsx } = await completeStructured({ prompt, model, signal, clientOptions,
    systemPrompt: SYSTEM_PROMPT, temperature: 0.3, validate: validateArtifact });
  return {
    content: [`**${title}**`, explanation].filter(Boolean).join('\n\n'),
    file: { type: 'artifact', runtime: 'react', title, explanation, jsx },
  };
}

module.exports = { generateArtifact };

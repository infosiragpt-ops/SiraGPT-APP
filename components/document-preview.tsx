"use client"

import React from "react"
import { PreviewOverlay, PreviewTitle, previewMenuLayer } from "@/components/viewers/preview-overlay"
import dynamic from "next/dynamic"
import { X, AlertCircle, Check, ChevronDown, RotateCw, ChevronLeft, ChevronRight, Copy, Download, ExternalLink, Minus, Plus, FilePenLine, MoreHorizontal, Maximize2, Minimize2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { DocumentArtifactIcon } from "@/components/doc/document-artifact-chrome"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { useDocumentPreviewOverlay } from "@/hooks/use-mobile"
import { cn, downloadUrlAsFile } from "@/lib/utils"
import { checkedVersionResponse, isVersionAsset, isVersionProblem } from "@/lib/documents/version-error"
import { notifyDownloadFailure, VersionNotice } from "@/components/doc/version-notice"
import { normalizeBackendAssetUrl } from "@/lib/attachment-url"
import {
  authSessionSignal,
  captureAuthSession,
  createAuthenticatedFetch,
  isAuthSessionCurrent,
  isTrustedSiraApiUrl,
} from "@/lib/authenticated-fetch"
import { toast } from "sonner"
import DOMPurify from "dompurify"


import { ThinkingIndicator } from "@/components/ui/thinking-indicator"
import { CONVERSION_LOADING_LABEL, PREVIEW_LOADING_LABEL, fetchWithTransientRetry, resolvePreviewGate } from "@/lib/document-preview-gate"
import { statisticalPreviewPath, readStatisticalPreviewResponse } from "@/lib/tabular-preview"
import { originalSource, type CopyAction } from "@/lib/documents/original"
import type { AttachmentLike } from "@/components/viewers/UnifiedDocumentViewer"
import {
  isSameLogicalWordDocument,
  type PreviewVersionSnapshot,
} from "@/lib/word-preview-transition"

// Keep the full document viewer (pdf.js, DOCX/XLSX/PPTX renderers, etc.) out
// of the eager chat bundle. The same tested PdfRenderer is loaded only when a
// generated Office preview has actually been converted to PDF.
const PdfRenderer = dynamic(
  () => import("@/components/viewers/UnifiedDocumentViewer").then(module => module.PdfRenderer),
  { ssr: false, loading: () => null },
)

const ServerConvertedPdfRenderer = dynamic(
  () => import("@/components/viewers/UnifiedDocumentViewer").then(module => module.ServerConvertedPdfRenderer),
  { ssr: false, loading: () => null },
)

const SpreadsheetPreview = dynamic(
  () => import("@/components/viewers/spreadsheet-preview").then(module => module.SpreadsheetPreview),
  { ssr: false, loading: () => null },
)

const StatisticalDataPreview = dynamic(
  () => import("@/components/viewers/statistical-preview").then(module => module.StatisticalDataPreview),
  { ssr: false, loading: () => null },
)

const ASSET_BASE_URL = (
  process.env.NEXT_PUBLIC_IMAGE_URL
  || process.env.NEXT_PUBLIC_API_URL
  || "http://localhost:5000"
).replace(/\/api\/?$/, "").replace(/\/+$/, "")
const authenticatedAssetFetch = createAuthenticatedFetch({ apiBaseUrl: ASSET_BASE_URL })

function fetchPreviewAsset(url: string): Promise<Response> {
  const signal = authSessionSignal()
  const normalized = normalizeBackendAssetUrl(url, process.env.NEXT_PUBLIC_IMAGE_URL)
  if (/^(data:|blob:)/i.test(normalized)) return fetch(normalized, { signal })
  return fetchWithTransientRetry(() => (
    isTrustedSiraApiUrl(normalized, ASSET_BASE_URL)
      ? authenticatedAssetFetch(normalized, { cache: "no-store", signal })
      : fetch(normalized, { signal })
  ), { signal }).then(response => checkedVersionResponse(response, normalized, signal, ASSET_BASE_URL))
}

/**
 * DocumentPreview — right-pane viewer for generated documents.
 *
 * Supports data URLs and same-origin URLs, so it works for freshly
 * generated files and after chat reloads when the data URL is persisted
 * in the message payload.
 */
export type DocumentPreviewTarget =
  | string
  | {
      url: string
      downloadUrl?: string
      filename?: string
      // Keep the opened source explicit for chat edits; never infer access from a URL.
      fileId?: string
      artifactId?: string
      // Explicit high-fidelity preview endpoint (server-side soffice→PDF). When
      // set, the viewer renders THIS as a real PDF for Word/presentations.
      // Spreadsheets open as cells. Used for message-attached
      // generated documents whose bytes live at a /uploads path (no artifact id).
      previewPdfUrl?: string
      // Composer/upload gate. When false (or status is still `uploading`),
      // the pane stays on the professional loading state and does not
      // paint final pages from a local/partial object.
      ready?: boolean
      status?: string
      uploadProgress?: number
      /** Human version label when displaying an edited copy vs preserved original. */
      versionLabel?: string
      /** Preserved original (or previous) snapshot for one-click comparison/download. */
      originalVersion?: PreviewVersionSnapshot | null
    }

interface DocumentPreviewProps {
  copyAction?: CopyAction
  url: DocumentPreviewTarget
  onClose: () => void
}

type PreviewFormat = "pdf" | "docx" | "doc" | "xlsx" | "csv" | "svg" | "pptx" | "html" | "sav" | "zsav" | "por" | "text" | "unknown"

type State =
  | { kind: "loading"; message?: string }
  | { kind: "pdf" }
  | { kind: "pdfBlob"; file: File }
  | { kind: "svg" }
  | { kind: "docxNative"; buffer: ArrayBuffer }
  | { kind: "spreadsheet"; buffer: ArrayBuffer }
  | { kind: "statistical" }
  | { kind: "html"; html: string; warnings: string[] }
  | { kind: "iframeHtml"; html: string }
  | { kind: "text"; text: string; truncated: boolean }
  | { kind: "unsupported"; message: string }
  | { kind: "error"; message: string }

const MIN_PREVIEW_ZOOM = 0.25
const MAX_PREVIEW_ZOOM = 2
const PREVIEW_ZOOM_STEP = 0.1
// Presets del menú desplegable de zoom del encabezado.
const ZOOM_PRESETS = [0.25, 0.5, 0.75, 0.9, 1, 1.25, 1.5, 2] as const
// Wide panes keep title, controls and actions on ONE row; narrower panes
// drop the controls to a second centered row so nothing gets squeezed.
const INLINE_TOOLBAR_MIN_WIDTH = 720

const previewHeaderClass =
  "border-b border-white/45 bg-white/72 shadow-[0_18px_50px_rgba(23,23,23,0.08)] backdrop-blur-2xl supports-[backdrop-filter]:bg-white/58 dark:border-white/10 dark:bg-zinc-950/72 dark:shadow-black/25"

const previewIconButtonClass =
  "h-9 w-9 rounded-full border border-white/60 bg-white/68 text-zinc-700 shadow-[inset_0_1px_0_rgba(255,255,255,0.75),0_10px_24px_rgba(23,23,23,0.08)] backdrop-blur-xl transition-all hover:-translate-y-0.5 hover:bg-white/88 hover:text-zinc-950 hover:shadow-[inset_0_1px_0_rgba(255,255,255,0.9),0_14px_30px_rgba(23,23,23,0.12)] dark:border-white/10 dark:bg-white/10 dark:text-zinc-200 dark:hover:bg-white/16"

const previewControlShellClass =
  "rounded-full border border-white/65 bg-white/70 px-2 py-1.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.85),0_18px_44px_rgba(23,23,23,0.16)] backdrop-blur-2xl supports-[backdrop-filter]:bg-white/56 dark:border-white/10 dark:bg-zinc-950/62 dark:shadow-black/30"

const previewMetricClass =
  "inline-flex h-8 min-w-[4.6rem] items-center justify-center gap-1 rounded-full border border-white/60 bg-white/68 px-3 py-1.5 text-center text-xs font-semibold tabular-nums text-zinc-700 shadow-[inset_0_1px_0_rgba(255,255,255,0.8)] backdrop-blur-xl dark:border-white/10 dark:bg-white/10 dark:text-zinc-100"

const FORMAT_EXTENSION: Record<PreviewFormat, string> = {
  pdf: "pdf",
  docx: "docx",
  doc: "doc",
  xlsx: "xlsx",
  csv: "csv",
  svg: "svg",
  pptx: "pptx",
  html: "html",
  text: "txt",
  sav: "sav",
  zsav: "zsav",
  por: "por",
  unknown: "bin",
}

// Plain-text artifacts (transcripciones, logs, código, subtítulos) render in a
// code-style viewer with line numbers instead of the "no soportado" dead end.
const TEXT_PREVIEW_EXTENSIONS = [
  "txt", "text", "md", "markdown", "log", "json", "jsonl", "ndjson", "srt", "vtt",
  "sps", "tex", "r", "rmd", "yaml", "yml", "toml", "ini", "cfg", "conf", "env", "xml", "tsv",
  "js", "mjs", "cjs", "jsx", "ts", "tsx", "py", "rb", "go", "rs", "java", "kt",
  "c", "h", "cpp", "hpp", "cs", "php", "swift", "sh", "bash", "zsh", "sql", "css", "scss",
]
const TEXT_PREVIEW_EXTENSION_RE = new RegExp(`\\.(${TEXT_PREVIEW_EXTENSIONS.join("|")})$`)
// Keep the DOM light for huge files; the full file is still one click away.
const MAX_TEXT_PREVIEW_CHARS = 2_000_000

function inferFormat(url: string): PreviewFormat {
  const dataMatch = /^data:([^;,]+)/i.exec(url)
  if (dataMatch) {
    const mime = dataMatch[1].toLowerCase()
    if (mime.includes("spss-sav") || mime.includes("x-sav")) return "sav"
    if (mime.includes("spss-por")) return "por"
    if (mime.includes("pdf")) return "pdf"
    if (mime.includes("wordprocessingml.document")) return "docx"
    if (mime.includes("msword")) return "doc"
    if (mime.includes("spreadsheetml.sheet")) return "xlsx"
    if (mime.includes("presentationml.presentation")) return "pptx"
    if (mime.includes("svg")) return "svg"
    if (mime.includes("html")) return "html"
    if (mime.includes("csv")) return "csv"
    if (mime.startsWith("text/") || mime.includes("json") || mime.includes("xml") || mime.includes("yaml")) return "text"
    return "unknown"
  }

  const clean = url.toLowerCase().split("?")[0].split("#")[0]
  if (clean.endsWith(".sav")) return "sav"
  if (clean.endsWith(".zsav")) return "zsav"
  if (clean.endsWith(".por")) return "por"
  if (clean.endsWith(".pdf")) return "pdf"
  if (clean.endsWith(".docx")) return "docx"
  if (clean.endsWith(".doc")) return "doc"
  if (clean.endsWith(".xlsx")) return "xlsx"
  if (clean.endsWith(".csv")) return "csv"
  if (clean.endsWith(".svg")) return "svg"
  if (clean.endsWith(".pptx")) return "pptx"
  if (clean.endsWith(".html") || clean.endsWith(".htm")) return "html"
  if (TEXT_PREVIEW_EXTENSION_RE.test(clean)) return "text"
  return "unknown"
}

function friendlyPreviewError(message: string) {
  const status = /^HTTP (\d{3})$/.exec(message.trim())?.[1]
  if (!status) return message
  if (status === "404") return "El archivo ya no está disponible."
  if (status === "401" || status === "403") return "Tu sesión no tiene acceso a este archivo. Vuelve a iniciar sesión."
  if (status.startsWith("5") || status === "408" || status === "429") return "El servidor tardó en responder. Vuelve a intentarlo en unos segundos."
  return `No se pudo abrir el archivo (HTTP ${status}).`
}

function inferFilename(url: string, format: PreviewFormat) {
  if (url.startsWith("data:")) return `documento.${FORMAT_EXTENSION[format] || "bin"}`
  try {
    const clean = url.split("?")[0].split("#")[0]
    return decodeURIComponent(clean.split("/").pop() || `documento.${FORMAT_EXTENSION[format]}`)
  } catch {
    return `documento.${FORMAT_EXTENSION[format]}`
  }
}

function escapeHtml(value: unknown) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
}

function cloneArrayBuffer(buffer: ArrayBuffer) {
  return buffer.slice(0)
}

function paginateOverflowingDocxSections(root: HTMLElement) {
  const sections = Array.from(root.querySelectorAll<HTMLElement>("section.docx, section.docx-preview-doc"))
  if (sections.length !== 1) return
  const source = sections[0]
  const wrapper = source.parentElement
  if (!wrapper) return

  const computed = window.getComputedStyle(source)
  const pageHeight = Number.parseFloat(computed.minHeight || "") || Number.parseFloat(computed.height || "") || 1122
  const pageWidth = source.getBoundingClientRect().width
  if (!pageHeight || source.scrollHeight <= pageHeight * 1.15) return

  const contentParent = source.children.length === 1 && source.firstElementChild instanceof HTMLElement
    ? source.firstElementChild
    : source
  const nodes = Array.from(contentParent.childNodes)
  if (nodes.length < 2) return

  const createPage = () => {
    const page = source.cloneNode(false) as HTMLElement
    page.removeAttribute("id")
    page.style.width = `${pageWidth}px`
    page.style.height = `${pageHeight}px`
    page.style.minHeight = `${pageHeight}px`
    page.style.overflow = "hidden"
    const content = contentParent === source
      ? page
      : contentParent.cloneNode(false) as HTMLElement
    if (content !== page) page.appendChild(content)
    wrapper.appendChild(page)
    return { page, content }
  }

  source.remove()
  let current = createPage()
  for (const node of nodes) {
    current.content.appendChild(node)
    if (current.page.scrollHeight > current.page.clientHeight + 8 && current.content.childNodes.length > 1) {
      current.content.removeChild(node)
      current = createPage()
      current.content.appendChild(node)
    }
  }
}

function tableHtml(rows: unknown[][], options: { title?: string; truncated?: string } = {}) {
  if (!rows.length) {
    return `<section class="sgpt-sheet"><div class="sgpt-tab">${escapeHtml(options.title || "Hoja")}</div><p class="sgpt-muted">Sin datos para mostrar.</p></section>`
  }
  const body = rows.map((row, index) => {
    const Tag = index === 0 ? "th" : "td"
    const cells = row.map((cell) => `<${Tag}>${escapeHtml(cell)}</${Tag}>`).join("")
    return `<tr>${cells}</tr>`
  }).join("")
  return [
    `<section class="sgpt-sheet">`,
    options.title ? `<div class="sgpt-tab">${escapeHtml(options.title)}</div>` : "",
    `<table>${body}</table>`,
    options.truncated ? `<p class="sgpt-muted">${escapeHtml(options.truncated)}</p>` : "",
    `</section>`,
  ].join("")
}

function previewShell(innerHtml: string) {
  return `
    <style>
      .sgpt-preview { color:#111827; font-family: ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
      .sgpt-preview .sgpt-sheet { margin:0 auto 24px; max-width:1100px; overflow:auto; border:1px solid #e5e7eb; border-radius:16px; background:white; box-shadow:0 20px 50px rgba(23,23,23,.06); }
      .sgpt-preview .sgpt-tab { display:inline-flex; margin:12px 12px 0; border-radius:999px; background:#eef2ff; color:#3a3a3a; padding:6px 12px; font-size:12px; font-weight:700; }
      .sgpt-preview table { width:100%; border-collapse:collapse; margin-top:12px; font-size:12px; }
      .sgpt-preview th { background:#111827; color:#fff; font-weight:700; text-align:left; padding:9px 10px; white-space:nowrap; }
      .sgpt-preview td { border-top:1px solid #eef2f7; padding:8px 10px; max-width:320px; overflow:hidden; text-overflow:ellipsis; vertical-align:top; }
      .sgpt-preview tr:nth-child(even) td { background:#f9fafb; }
      .sgpt-preview .sgpt-muted { color:#6b7280; font-size:12px; margin:10px 12px 14px; }
      .sgpt-preview.docx { font-family:"Times New Roman", Georgia, serif; font-size:15px; line-height:1.75; max-width:780px; margin:0 auto; }
      .sgpt-preview.docx h1 { font-size:24px; text-align:center; margin:24px 0 14px; }
      .sgpt-preview.docx h2 { font-size:20px; margin:20px 0 10px; }
      .sgpt-preview.docx h3 { font-size:17px; margin:16px 0 8px; }
      .sgpt-preview.docx p { margin:0 0 12px; text-align:justify; }
      .sgpt-preview.docx table { font-size:13px; }
      .sgpt-preview.docx img { max-width:100%; height:auto; }
    </style>
    ${innerHtml}
  `
}

function sanitizeClientPreviewHtml(html: string) {
  return DOMPurify.sanitize(html, {
    USE_PROFILES: { html: true },
    ADD_TAGS: ["style"],
    ADD_ATTR: ["target", "rel"],
    FORBID_TAGS: ["script", "iframe", "object", "embed", "base", "form", "input", "button"],
    FORBID_ATTR: ["srcdoc"],
  })
}

function parseCsv(text: string, maxRows = 80) {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ""
  let inQuotes = false

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i]
    const next = text[i + 1]
    if (char === '"' && inQuotes && next === '"') {
      cell += '"'
      i += 1
      continue
    }
    if (char === '"') {
      inQuotes = !inQuotes
      continue
    }
    if (char === "," && !inQuotes) {
      row.push(cell)
      cell = ""
      continue
    }
    if ((char === "\n" || char === "\r") && !inQuotes) {
      if (char === "\r" && next === "\n") i += 1
      row.push(cell)
      rows.push(row)
      row = []
      cell = ""
      if (rows.length >= maxRows) break
      continue
    }
    cell += char
  }
  if (cell.length || row.length) {
    row.push(cell)
    if (rows.length < maxRows) rows.push(row)
  }
  return rows
}

async function renderPptx(buffer: ArrayBuffer) {
  const mod = await import("jszip")
  const JSZip = mod.default || mod
  const zip = await JSZip.loadAsync(buffer)
  const slideNames = Object.keys(zip.files)
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name))
    .sort((a, b) => {
      const ai = Number(a.match(/slide(\d+)\.xml/i)?.[1] || 0)
      const bi = Number(b.match(/slide(\d+)\.xml/i)?.[1] || 0)
      return ai - bi
    })
    .slice(0, 40)

  const parser = typeof DOMParser !== "undefined" ? new DOMParser() : null
  const slides: string[] = []

  for (let index = 0; index < slideNames.length; index += 1) {
    const xml = await zip.files[slideNames[index]].async("text")
    let texts: string[] = []

    if (parser) {
      const doc = parser.parseFromString(xml, "application/xml")
      texts = Array.from(doc.getElementsByTagName("a:t"))
        .map((node) => node.textContent?.trim() || "")
        .filter(Boolean)
    } else {
      texts = Array.from(xml.matchAll(/<a:t[^>]*>([\s\S]*?)<\/a:t>/g))
        .map((match) => match[1]?.replace(/&amp;/g, "&").trim() || "")
        .filter(Boolean)
    }

    const title = texts[0] || `Diapositiva ${index + 1}`
    const bullets = texts.slice(1, 9)
      .map((text) => `<li>${escapeHtml(text)}</li>`)
      .join("")
    slides.push(`
      <section class="sgpt-slide">
        <div class="sgpt-slide-kicker">Diapositiva ${index + 1}</div>
        <h2>${escapeHtml(title)}</h2>
        ${bullets ? `<ul>${bullets}</ul>` : `<p class="sgpt-muted">Sin texto extra en esta diapositiva.</p>`}
      </section>
    `)
  }

  const body = slides.length
    ? slides.join("")
    : `<section class="sgpt-slide"><h2>Presentación</h2><p class="sgpt-muted">No se detectó texto legible en las diapositivas. Descarga el archivo para abrirlo en PowerPoint.</p></section>`

  return previewShell(`
    <style>
      .sgpt-deck { max-width:980px; margin:0 auto; }
      .sgpt-slide { min-height:420px; margin:0 auto 24px; border:1px solid #e5e7eb; border-radius:24px; background:#fff; padding:42px 48px; box-shadow:0 24px 70px rgba(23,23,23,.08); }
      .sgpt-slide-kicker { color:#727272; font-size:12px; letter-spacing:.14em; text-transform:uppercase; font-weight:800; margin-bottom:18px; }
      .sgpt-slide h2 { color:#111827; font-size:34px; line-height:1.12; margin:0 0 24px; letter-spacing:0; }
      .sgpt-slide ul { margin:0; padding-left:22px; color:#3f3f3f; font-size:19px; line-height:1.55; }
      .sgpt-slide li { margin:0 0 10px; }
    </style>
    <div class="sgpt-preview sgpt-deck">${body}</div>
  `)
}

// High-fidelity preview endpoint for agent artifacts: the backend converts
// office files to PDF with LibreOffice headless (cached) and this viewer
// renders the PDF — real pages, real layout, zoom — instead of hand-rolled
// HTML tables. Returns null for URLs without a server-side preview.
function derivePreviewPdfUrl(assetUrl: string): string | null {
  const match = /^(.*\/api\/agent\/artifact\/[a-f0-9]{6,40})(\?.*)?$/i.exec(assetUrl || "")
  if (!match) return null
  return `${match[1]}/preview.pdf${match[2] || ""}`
}

export function DocumentPreview({ url, onClose, copyAction }: DocumentPreviewProps) {
  const [state, setState] = React.useState<State>({ kind: "loading" })
  const stateKindRef = React.useRef<State["kind"]>("loading")
  stateKindRef.current = state.kind
  // Bumped by «Reintentar» to re-run the loader effect.
  const [reloadKey, setReloadKey] = React.useState(0)
  const [isDownloading, setIsDownloading] = React.useState(false)
  const [isRefreshingCopy, setIsRefreshingCopy] = React.useState(false)
  const [viewingOriginal, setViewingOriginal] = React.useState(false)
  const [zoom, setZoom] = React.useState(1)
  const [activePage, setActivePage] = React.useState(1)
  const [pageCount, setPageCount] = React.useState(1)
  const isOverlay = useDocumentPreviewOverlay()
  const Title = isOverlay ? PreviewTitle : "h2"
  const overlayRef = React.useRef<HTMLDivElement | null>(null)
  const [isFullscreen, setIsFullscreen] = React.useState(false)
  const [toolbarContainer, setToolbarContainer] = React.useState<HTMLDivElement | null>(null)
  const scrollRef = React.useRef<HTMLDivElement | null>(null)
  const docxRootRef = React.useRef<HTMLDivElement | null>(null)
  const docxStyleRef = React.useRef<HTMLDivElement | null>(null)
  const [docxNativeReady, setDocxNativeReady] = React.useState(false)
  const lastLoadedWordRef = React.useRef<PreviewVersionSnapshot | null>(null)

  const originalVersion = typeof url === "string" ? null : (url.originalVersion || null)
  const incomingIdentity = typeof url === "string" ? url : (url.artifactId || url.downloadUrl || url.url)
  React.useEffect(() => {
    setViewingOriginal(false)
  }, [incomingIdentity])

  const activeTarget: DocumentPreviewTarget = viewingOriginal && originalVersion ? originalVersion : url
  const activeVersionLabel = typeof activeTarget === "string"
    ? null
    : (activeTarget.versionLabel || (viewingOriginal ? "Original" : null))

  // Resolve the URL through `normalizeBackendAssetUrl` so an absolute
  // `/uploads/...` URL the backend baked in gets rewritten to the
  // frontend's NEXT_PUBLIC_IMAGE_URL host. Fixes "Failed to fetch"
  // when BASE_URL on the server is unreachable from the browser
  // (production deploys, mixed-content, leftover localhost).
  const previewUrl = React.useMemo(() => {
    const raw = typeof activeTarget === "string" ? activeTarget : activeTarget.url
    return normalizeBackendAssetUrl(raw, process.env.NEXT_PUBLIC_IMAGE_URL)
  }, [activeTarget])
  const downloadUrl = React.useMemo(() => typeof activeTarget === "string" ? previewUrl : (activeTarget.downloadUrl || activeTarget.url), [previewUrl, activeTarget])
  // Explicit high-fidelity endpoint passed by the caller (soffice→PDF for
  // files whose bytes live at /uploads, so derivePreviewPdfUrl can't infer it).
  const explicitPdfUrl = React.useMemo(() => {
    const raw = typeof activeTarget === "string" ? null : (activeTarget.previewPdfUrl || null)
    return raw ? normalizeBackendAssetUrl(raw, process.env.NEXT_PUBLIC_IMAGE_URL) : null
  }, [activeTarget])
  const previewGate = React.useMemo(() => {
    if (typeof activeTarget === "string") {
      return { ready: true, phase: "ready" as const, progress: 100, label: "" }
    }
    if (activeTarget.ready === false || activeTarget.status === "uploading") {
      return resolvePreviewGate({
        id: "temp-pending",
        status: activeTarget.status || "uploading",
        uploadProgress: activeTarget.uploadProgress,
      })
    }
    return { ready: true, phase: "ready" as const, progress: 100, label: "" }
  }, [activeTarget])
  const format = React.useMemo(() => {
    const fromUrl = inferFormat(previewUrl)
    // Prefer the real document type for Word files: the chat sometimes hands
    // us an HTML preview data URL (mammoth) even though the underlying
    // artifact is a real .docx/.doc. In that case render the original bytes
    // natively so the preview matches the document "tal cual" instead of the
    // degraded HTML version (which also avoids the fragile iframe path).
    const nameSource = typeof activeTarget !== "string" ? (activeTarget.filename || activeTarget.downloadUrl || "") : ""
    const fromName = nameSource ? inferFormat(nameSource) : "unknown"
    if (["docx", "doc", "xlsx", "sav", "zsav", "por"].includes(fromName)) {
      const realBytesUrl = typeof activeTarget !== "string" ? (activeTarget.downloadUrl || "") : previewUrl
      if (realBytesUrl && !realBytesUrl.startsWith("data:")) return fromName
    }
    if (fromUrl !== "unknown") return fromUrl
    if (fromName !== "unknown") return fromName
    return fromUrl
  }, [previewUrl, activeTarget])
  const filename = React.useMemo(() => {
    if (typeof activeTarget !== "string" && activeTarget.filename) return activeTarget.filename
    return inferFilename(downloadUrl, format)
  }, [downloadUrl, format, activeTarget])
  const statisticalPath = React.useMemo(() => statisticalPreviewPath({
    artifactId: typeof activeTarget === "string" ? null : activeTarget.artifactId,
    fileId: typeof activeTarget === "string" ? null : activeTarget.fileId,
    url: downloadUrl,
  }), [activeTarget, downloadUrl])
  const currentWordSnapshot = React.useMemo<PreviewVersionSnapshot>(() => ({
    url: previewUrl,
    downloadUrl,
    filename,
    fileId: typeof activeTarget === "string" ? undefined : activeTarget.fileId,
    artifactId: typeof activeTarget === "string" ? undefined : activeTarget.artifactId,
    versionLabel: activeVersionLabel || undefined,
  }), [previewUrl, downloadUrl, filename, activeTarget, activeVersionLabel])
  const loadStatisticalPage = React.useCallback(async (offset: number) => {
    if (!statisticalPath) throw new Error("El archivo todavía no tiene una copia disponible. Vuelve a abrirlo tras cargarlo.")
    const response = await fetchPreviewAsset(`${statisticalPath}?limit=100&offset=${offset}`)
    return readStatisticalPreviewResponse(response)
  }, [statisticalPath])
  const problem = state.kind === "error" && isVersionProblem(state.message) ? state.message : undefined
  const original = !problem && copyAction && typeof activeTarget !== "string" && activeTarget.filename && originalSource({
    name: activeTarget.filename, artifactId: activeTarget.artifactId, fileId: activeTarget.fileId, status: activeTarget.status, ready: previewGate.ready,
  })
  const formatLabel = (FORMAT_EXTENSION[format] || "documento").toUpperCase()
  const canUsePreviewControls = ["svg", "docxNative", "html", "iframeHtml", "text"].includes(state.kind)
  const pdfPreviewAttachment = React.useMemo<AttachmentLike | null>(() => (
    state.kind === "pdfBlob"
      ? { name: state.file.name, file: state.file }
      : state.kind === "pdf" ? { name: filename, url: previewUrl } : null
  ), [filename, previewUrl, state])
  const previewZoomStyle = React.useMemo(
    () => ({ zoom }) as React.CSSProperties & { zoom: number },
    [zoom],
  )

  const getDocxNativePages = React.useCallback((): HTMLElement[] => {
    const root = docxRootRef.current
    if (!root) return []
    return Array.from(root.querySelectorAll<HTMLElement>("section.docx, section.docx-preview-doc"))
  }, [])

  const updatePageMetrics = React.useCallback(() => {
    const el = scrollRef.current
    if (!el || !canUsePreviewControls) {
      setActivePage(1)
      setPageCount(1)
      return
    }

    if (state.kind === "docxNative") {
      const pages = getDocxNativePages()
      if (pages.length === 0) {
        setActivePage(1)
        setPageCount(1)
        return
      }
      const scrollRect = el.getBoundingClientRect()
      let bestPage = 1
      let bestVisible = -1
      let bestDistance = Number.POSITIVE_INFINITY
      pages.forEach((page, index) => {
        const rect = page.getBoundingClientRect()
        const visible = Math.max(0, Math.min(rect.bottom, scrollRect.bottom) - Math.max(rect.top, scrollRect.top))
        const distance = Math.abs(rect.top - scrollRect.top)
        if (visible > bestVisible || (visible === bestVisible && distance < bestDistance)) {
          bestVisible = visible
          bestDistance = distance
          bestPage = index + 1
        }
      })
      setPageCount(pages.length)
      setActivePage(bestPage)
      return
    }

    const viewport = Math.max(1, el.clientHeight)
    const total = Math.max(1, Math.ceil(Math.max(el.scrollHeight, viewport) / viewport))
    const current = Math.min(total, Math.max(1, Math.floor((el.scrollTop + viewport * 0.35) / viewport) + 1))

    setPageCount((previous) => (previous === total ? previous : total))
    setActivePage((previous) => (previous === current ? previous : current))
  }, [canUsePreviewControls, getDocxNativePages, state.kind])

  // Keep a stable reference to the latest page-metrics updater so the docx
  // render effect can call it without listing it as a dependency. Without
  // this, the callback identity churn re-ran the render effect, whose cleanup
  // wiped the rendered DOM — the document flashed then went blank.
  const updatePageMetricsRef = React.useRef(updatePageMetrics)
  React.useEffect(() => {
    updatePageMetricsRef.current = updatePageMetrics
  }, [updatePageMetrics])

  const setBoundedZoom = React.useCallback((nextZoom: number) => {
    setZoom(Math.min(MAX_PREVIEW_ZOOM, Math.max(MIN_PREVIEW_ZOOM, Number(nextZoom.toFixed(2)))))
  }, [])

  const goToPreviewPage = React.useCallback((page: number) => {
    const el = scrollRef.current
    if (!el) return
    const targetPage = Math.min(Math.max(page, 1), pageCount)
    if (state.kind === "docxNative") {
      const pages = getDocxNativePages()
      const pageEl = pages[targetPage - 1]
      if (pageEl) {
        const scrollRect = el.getBoundingClientRect()
        const pageRect = pageEl.getBoundingClientRect()
        el.scrollTo({
          top: el.scrollTop + pageRect.top - scrollRect.top - 12,
          behavior: "smooth",
        })
      }
      setActivePage(targetPage)
      return
    }
    el.scrollTo({
      top: (targetPage - 1) * Math.max(1, el.clientHeight),
      behavior: "smooth",
    })
    setActivePage(targetPage)
  }, [getDocxNativePages, pageCount, state.kind])

  const download = React.useCallback(async () => {
    if (isDownloading) return
    setIsDownloading(true)
    try {
      await downloadUrlAsFile(downloadUrl, filename)
    } catch (error) {
      notifyDownloadFailure(error)
    } finally {
      setIsDownloading(false)
    }
  }, [downloadUrl, filename, isDownloading])

  const spreadsheetVisualAttachment = React.useMemo<AttachmentLike>(() => ({
    name: filename, url: downloadUrl,
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    id: typeof activeTarget === "string" ? undefined : activeTarget.fileId,
    artifactId: typeof activeTarget === "string" ? undefined : activeTarget.artifactId,
  }), [filename, downloadUrl, activeTarget])
  const spreadsheetPdfUrl = explicitPdfUrl || derivePreviewPdfUrl(downloadUrl) || derivePreviewPdfUrl(previewUrl) || undefined

  const [textCopied, setTextCopied] = React.useState(false)
  const copyText = React.useCallback(async () => {
    if (state.kind !== "text") return
    const ok = await copyPlainText(state.text)
    if (!ok) {
      toast.error("No se pudo copiar el texto")
      return
    }
    setTextCopied(true)
    toast.success("Texto copiado")
  }, [state])
  React.useEffect(() => {
    if (!textCopied) return
    const timer = window.setTimeout(() => setTextCopied(false), 2000)
    return () => window.clearTimeout(timer)
  }, [textCopied])

  const headerRef = React.useRef<HTMLDivElement | null>(null)
  const [headerWide, setHeaderWide] = React.useState(false)
  React.useEffect(() => {
    const el = headerRef.current
    if (!el || typeof ResizeObserver === "undefined") return
    const measure = () => setHeaderWide(el.clientWidth >= INLINE_TOOLBAR_MIN_WIDTH)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  const inlineToolbar = headerWide && !isOverlay

  const openInNewTab = React.useCallback(() => {
    if (typeof window === "undefined") return
    window.open(downloadUrl, "_blank", "noopener,noreferrer")
  }, [downloadUrl])

  // Pantalla completa sobre el contenedor del visor. Si la Fullscreen API no
  // está disponible o deniega el permiso, cae a abrir el binario en pestaña.
  const toggleFullscreen = React.useCallback(() => {
    if (typeof document === "undefined") return
    const el = overlayRef.current
    try {
      if (document.fullscreenElement) {
        void document.exitFullscreen().catch(() => {})
      } else if (el?.requestFullscreen) {
        void el.requestFullscreen().catch(() => {
          if (typeof window !== "undefined") window.open(downloadUrl, "_blank", "noopener,noreferrer")
        })
      } else if (typeof window !== "undefined") {
        window.open(downloadUrl, "_blank", "noopener,noreferrer")
      }
    } catch {
      if (typeof window !== "undefined") window.open(downloadUrl, "_blank", "noopener,noreferrer")
    }
  }, [downloadUrl])

  React.useEffect(() => {
    if (typeof document === "undefined") return
    const onFullscreenChange = () => setIsFullscreen(!!document.fullscreenElement)
    document.addEventListener("fullscreenchange", onFullscreenChange)
    return () => document.removeEventListener("fullscreenchange", onFullscreenChange)
  }, [])

  React.useEffect(() => {
    if (isSameLogicalWordDocument(lastLoadedWordRef.current, currentWordSnapshot)) {
      return
    }
    setZoom(1)
    setActivePage(1)
    setPageCount(1)
  }, [previewUrl, currentWordSnapshot])

  React.useEffect(() => {
    if (!canUsePreviewControls) return
    const el = scrollRef.current
    if (!el) return

    const handleScroll = () => updatePageMetrics()
    const frame = window.requestAnimationFrame(updatePageMetrics)
    const delayedFrame = window.setTimeout(updatePageMetrics, 350)
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(updatePageMetrics) : null

    el.addEventListener("scroll", handleScroll, { passive: true })
    observer?.observe(el)
    if (el.firstElementChild instanceof HTMLElement) observer?.observe(el.firstElementChild)

    return () => {
      window.cancelAnimationFrame(frame)
      window.clearTimeout(delayedFrame)
      el.removeEventListener("scroll", handleScroll)
      observer?.disconnect()
    }
  }, [canUsePreviewControls, state.kind, updatePageMetrics, zoom])

  React.useEffect(() => {
    if (!canUsePreviewControls) return
    const el = scrollRef.current
    if (!el) return
    const onWheel = (event: WheelEvent) => {
      if (!(event.ctrlKey || event.metaKey)) return
      event.preventDefault()
      const factor = Math.exp(-event.deltaY * 0.0015)
      setBoundedZoom(zoom * factor)
    }
    el.addEventListener("wheel", onWheel, { passive: false })
    return () => el.removeEventListener("wheel", onWheel)
  }, [canUsePreviewControls, setBoundedZoom, zoom])

  React.useEffect(() => {
    if (state.kind !== "docxNative") {
      setDocxNativeReady(false)
      return
    }

    const root = docxRootRef.current
    const styleHost = docxStyleRef.current
    if (!root || !styleHost) return

    let cancelled = false
    setDocxNativeReady(false)
    root.replaceChildren()
    styleHost.replaceChildren()

    ;(async () => {
      try {
        const { renderAsync } = await import("docx-preview")
        if (cancelled) return
        await renderAsync(cloneArrayBuffer(state.buffer), root, styleHost, {
          className: "docx-preview-doc",
          inWrapper: true,
          ignoreWidth: false,
          ignoreHeight: false,
          ignoreFonts: false,
          breakPages: true,
          ignoreLastRenderedPageBreak: true,
          experimental: false,
          trimXmlDeclaration: true,
          useBase64URL: true,
          renderHeaders: true,
          renderFooters: true,
          renderFootnotes: true,
          renderEndnotes: true,
          renderChanges: false,
        })
        if (cancelled) return
        paginateOverflowingDocxSections(root)
        const style = document.createElement("style")
        style.textContent = `
          .sira-document-preview-docx .docx-wrapper,
          .sira-document-preview-docx .docx-preview-doc-wrapper {
            background: transparent !important;
            padding: 0 !important;
            display: flex !important;
            flex-direction: column !important;
            align-items: center !important;
            gap: 28px !important;
          }
          .sira-document-preview-docx section.docx,
          .sira-document-preview-docx section.docx-preview-doc {
            margin: 0 auto !important;
            border-radius: 2px !important;
            background: white !important;
            color: black !important;
            outline: 1px solid rgba(255,255,255,0.08) !important;
            box-shadow: 0 18px 50px rgba(0,0,0,0.34) !important;
          }
        `
        styleHost.appendChild(style)
        setDocxNativeReady(true)
        window.requestAnimationFrame(() => updatePageMetricsRef.current())
      } catch (error) {
        if (cancelled) return
        const message = error instanceof Error ? error.message : "No se pudo abrir el documento."
        setState({ kind: "error", message })
      }
    })()

    return () => {
      cancelled = true
      root.replaceChildren()
      styleHost.replaceChildren()
    }
  }, [state])

  React.useEffect(() => {
    if (!previewUrl) return
    if (!previewGate.ready) {
      setState({ kind: "loading", message: previewGate.label || PREVIEW_LOADING_LABEL })
      return
    }

    if (format === "pdf") {
      setState({ kind: "pdf" })
      return
    }

    if (["sav", "zsav", "por"].includes(format)) {
      setState({ kind: "statistical" })
      return
    }

    if (format === "svg") {
      setState({ kind: "svg" })
      return
    }

    const session = captureAuthSession()
    if (format === "html") {
      let cancelled = false
      setState({ kind: "loading" })
      ;(async () => {
        try {
          const resp = await fetchPreviewAsset(previewUrl)
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
          const html = await resp.text()
          if (cancelled || !isAuthSessionCurrent(session)) return
          setState({ kind: "iframeHtml", html: sanitizeClientPreviewHtml(html) })
        } catch (err: unknown) {
          if (cancelled || !isAuthSessionCurrent(session)) return
          const message = err instanceof Error ? err.message : "No se pudo abrir la vista previa."
          setState({ kind: "error", message })
        }
      })()
      return () => {
        cancelled = true
      }
    }

    if (format === "text") {
      let cancelled = false
      setState({ kind: "loading" })
      ;(async () => {
        try {
          const resp = await fetchPreviewAsset(previewUrl)
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
          const raw = (await resp.text()).replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n")
          if (cancelled || !isAuthSessionCurrent(session)) return
          setState({ kind: "text", text: raw, truncated: raw.length > MAX_TEXT_PREVIEW_CHARS })
        } catch (err: unknown) {
          if (cancelled || !isAuthSessionCurrent(session)) return
          const message = err instanceof Error ? err.message : "No se pudo abrir la vista previa."
          setState({ kind: "error", message })
        }
      })()
      return () => {
        cancelled = true
      }
    }

    if (!["docx", "doc", "xlsx", "csv", "pptx"].includes(format)) {
      setState({ kind: "unsupported", message: "Formato no soportado para previsualización." })
      return
    }

    let cancelled = false
    let softTimer: number | undefined
    const smoothWordUpdate = format === "docx"
      && isSameLogicalWordDocument(lastLoadedWordRef.current, currentWordSnapshot)
      && (stateKindRef.current === "docxNative" || stateKindRef.current === "pdfBlob")
    if (smoothWordUpdate) {
      setIsRefreshingCopy(true)
    } else {
      setIsRefreshingCopy(false)
      setState({ kind: "loading" })
    }

    ;(async () => {
      try {
        // For Word files the chat may pass an HTML preview data URL while the
        // real .docx bytes live at downloadUrl. Always fetch the actual
        // document bytes so the native renderer gets a valid DOCX.
        const assetUrl =
          ["docx", "doc", "xlsx"].includes(format) && previewUrl.startsWith("data:")
            ? downloadUrl
            : previewUrl

        // High-fidelity path FIRST: server-side soffice→PDF for office files.
        // Conversion failures may fall through to the client-side renderers.
        // A rejected version must never be replaced by a cached preview. An
        // explicit previewPdfUrl (message-attached generated docs) wins over
        // the inferred agent-artifact endpoint.
        const pdfEndpoint = explicitPdfUrl || derivePreviewPdfUrl(downloadUrl) || derivePreviewPdfUrl(assetUrl)
        if (pdfEndpoint && format !== "xlsx" && format !== "csv") {
          if (!smoothWordUpdate) setState({ kind: "loading", message: CONVERSION_LOADING_LABEL })
          const loadPdf = async () => {
            try {
              const response = await fetchPreviewAsset(pdfEndpoint)
              if (response.ok && (response.headers.get("content-type") || "").includes("pdf")) {
                const blob = await response.blob()
                // PDF.js reads asynchronously. Keep bytes with the preview, not
                // a temporary URL that a rapid version switch could revoke.
                return new File([blob], filename, { type: "application/pdf" })
              }
            } catch (error) {
              if (error instanceof Error && isVersionProblem(error.message)) throw error
            }
            return null
          }
          const showPdf = (file: File) => {
            if (format === "docx") lastLoadedWordRef.current = currentWordSnapshot
            setIsRefreshingCopy(false)
            setState({ kind: "pdfBlob", file })
          }
          const pdfTask = loadPdf()
          // When conversion is slow, allow only a fresh read of this exact
          // revision. A typed refusal must never trigger another renderer.
          const sameVersion = !isVersionAsset(pdfEndpoint, ASSET_BASE_URL) ||
            derivePreviewPdfUrl(normalizeBackendAssetUrl(assetUrl, process.env.NEXT_PUBLIC_IMAGE_URL)) === pdfEndpoint
          const fast = format === "docx" && sameVersion
            ? await Promise.race([pdfTask, new Promise<"waiting">(resolve => {
              softTimer = window.setTimeout(() => resolve("waiting"), 450)
            })])
            : await pdfTask
          if (cancelled || !isAuthSessionCurrent(session)) return
          if (fast === "waiting") {
            try {
              const response = await fetchPreviewAsset(assetUrl)
              if (!response.ok) throw new Error(`HTTP ${response.status}`)
              const buffer = await response.arrayBuffer()
              if (cancelled || !isAuthSessionCurrent(session)) return
              lastLoadedWordRef.current = currentWordSnapshot
              setIsRefreshingCopy(false)
              setState({ kind: "docxNative", buffer: cloneArrayBuffer(buffer) })
            } catch (error) {
              if (error instanceof Error && isVersionProblem(error.message)) throw error
              const file = await pdfTask
              if (cancelled || !isAuthSessionCurrent(session)) return
              if (!file) throw error
              showPdf(file)
              return
            }
            const file = await pdfTask
            if (file && !cancelled && isAuthSessionCurrent(session)) showPdf(file)
            return
          }
          if (fast) {
            showPdf(fast)
            return
          }
          if (!smoothWordUpdate) setState({ kind: "loading" })
        }

        const resp = await fetchPreviewAsset(assetUrl)
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`)

        if (format === "csv") {
          const text = await resp.text()
          if (cancelled || !isAuthSessionCurrent(session)) return
          const rows = parseCsv(text)
          setState({
            kind: "html",
            html: sanitizeClientPreviewHtml(previewShell(`<div class="sgpt-preview">${tableHtml(rows, { title: filename })}</div>`)),
            warnings: [],
          })
          return
        }

        const buffer = await resp.arrayBuffer()
        if (cancelled || !isAuthSessionCurrent(session)) return

        if (format === "xlsx") {
          setState({ kind: "spreadsheet", buffer })
          return
        }

        if (format === "pptx") {
          const html = await renderPptx(buffer)
          if (cancelled || !isAuthSessionCurrent(session)) return
          setState({ kind: "html", html: sanitizeClientPreviewHtml(html), warnings: [] })
          return
        }

        if (format === "docx") {
          lastLoadedWordRef.current = currentWordSnapshot
          setIsRefreshingCopy(false)
          setState({ kind: "docxNative", buffer: cloneArrayBuffer(buffer) })
          return
        }

        // Share the browser-mapped package entry with the viewer and thumbnails.
        const mammoth = await import("mammoth")
        const result = await mammoth.convertToHtml(
          { arrayBuffer: buffer },
          {
            styleMap: [
              "p[style-name='Heading 1'] => h1:fresh",
              "p[style-name='Heading 2'] => h2:fresh",
              "p[style-name='Heading 3'] => h3:fresh",
            ],
          },
        )
        if (cancelled || !isAuthSessionCurrent(session)) return
        setState({
          kind: "html",
          html: sanitizeClientPreviewHtml(previewShell(`<article class="sgpt-preview docx">${result.value}</article>`)),
          warnings: (result.messages || []).map((m: { message?: string }) => m.message || "").filter(Boolean),
        })
      } catch (err: unknown) {
        if (cancelled || !isAuthSessionCurrent(session)) return
        setIsRefreshingCopy(false)
        const message = err instanceof Error ? err.message : "No se pudo abrir el documento."
        setState({ kind: "error", message })
      }
    })()

    return () => {
      cancelled = true
      setIsRefreshingCopy(false)
      if (softTimer !== undefined) window.clearTimeout(softTimer)
    }
  }, [filename, format, previewUrl, downloadUrl, explicitPdfUrl, previewGate.ready, previewGate.label, reloadKey, currentWordSnapshot])

  const previewControls = canUsePreviewControls ? (
        <nav aria-label="Navegación y zoom del documento" className="flex max-w-full justify-center">
          <div className={cn(
            "flex max-w-full flex-wrap items-center justify-center gap-1",
            previewControlShellClass,
            // In the title row the shell matches the h-9 action buttons.
            inlineToolbar && "h-9 flex-nowrap px-0.5 py-0.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.85)] dark:shadow-none",
          )}>
            {state.kind !== "text" && (<>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className={cn(previewIconButtonClass, "h-8 w-8")}
              data-testid="ppt-nav-prev"
              onClick={() => goToPreviewPage(activePage - 1)}
              disabled={activePage <= 1}
              title="Página anterior"
              aria-label="Página anterior"
            >
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <span data-testid="ppt-page-counter" className={previewMetricClass} aria-live="polite">
              {activePage} / {pageCount}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className={cn(previewIconButtonClass, "h-8 w-8")}
              data-testid="ppt-nav-next"
              onClick={() => goToPreviewPage(activePage + 1)}
              disabled={activePage >= pageCount}
              title="Página siguiente"
              aria-label="Página siguiente"
            >
              <ChevronRight className="h-4 w-4" />
            </Button>

            <span className="mx-1 h-6 w-px bg-zinc-300/70 dark:bg-white/10" aria-hidden="true" />
            </>)}

            <Button
              type="button"
              variant="ghost"
              size="icon"
              className={cn(previewIconButtonClass, "h-8 w-8")}
              onClick={() => setBoundedZoom(zoom - PREVIEW_ZOOM_STEP)}
              disabled={zoom <= MIN_PREVIEW_ZOOM}
              title="Alejar"
              aria-label="Alejar documento"
            >
              <Minus className="h-4 w-4" />
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  data-testid="ppt-zoom-select"
                  aria-label="Nivel de zoom"
                  title="Nivel de zoom"
                  className={cn(previewMetricClass, "cursor-pointer px-2.5 transition-colors hover:bg-white/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:hover:bg-white/16")}
                >
                  <span data-testid="ppt-zoom-value">{Math.round(zoom * 100)}%</span>
                  <ChevronDown className="h-3.5 w-3.5 opacity-60" aria-hidden="true" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="center" className="min-w-36" style={isOverlay ? previewMenuLayer : undefined}>
                {[...ZOOM_PRESETS].reverse().map((preset) => (
                  <DropdownMenuItem
                    key={preset}
                    onSelect={() => setBoundedZoom(preset)}
                    className="justify-between tabular-nums"
                  >
                    {Math.round(preset * 100)}%
                    {Math.abs(zoom - preset) < 0.001 && <Check className="h-4 w-4" aria-hidden="true" />}
                  </DropdownMenuItem>
                ))}
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => setBoundedZoom(1)}>Tamaño real (100%)</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className={cn(previewIconButtonClass, "h-8 w-8")}
              onClick={() => setBoundedZoom(zoom + PREVIEW_ZOOM_STEP)}
              disabled={zoom >= MAX_PREVIEW_ZOOM}
              title="Acercar"
              aria-label="Acercar documento"
            >
              <Plus className="h-4 w-4" />
            </Button>
          </div>
        </nav>
  ) : null

  // The real PDF renderer portals its controls here, preserving its own
  // page/zoom state. On wide panes the slot sits in the middle column of the
  // title row so title, controls and actions share one height.
  const toolbarSlot = (
    <div
      ref={setToolbarContainer}
      data-testid="document-preview-toolbar"
      className={cn("flex min-w-0 justify-center empty:hidden", inlineToolbar ? "col-start-2" : "px-2 pb-2")}
    >
      {previewControls}
    </div>
  )

  const header = (
    <div ref={headerRef} data-testid="document-preview-header" data-toolbar-layout={inlineToolbar ? "inline" : "stacked"} className={cn("sticky top-0 z-30 w-full shrink-0", previewHeaderClass)}>
      <div className={cn(
        "min-h-16 min-w-0 items-center gap-2 px-3",
        inlineToolbar ? "grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]" : "flex",
        isOverlay && "min-h-12 px-1 pt-[env(safe-area-inset-top)]",
      )}>
        {isOverlay && (
          <Button variant="ghost" size="icon" onClick={onClose} className="h-11 w-11 shrink-0 rounded-full" title="Cerrar" aria-label="Cerrar previsualización">
            <X className="h-5 w-5" />
          </Button>
        )}
        <div className={cn("flex min-w-0 flex-1 items-center gap-2 overflow-hidden", inlineToolbar && "col-start-1")}>
          {!isOverlay && <DocumentArtifactIcon format={format} />}
          <div className={cn("min-w-0 flex-1", isOverlay && "text-center")}>
            <Title className="truncate text-sm font-semibold text-foreground" title={filename}>{filename}</Title>
            {!isOverlay && (
              <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                <span>{formatLabel}</span>
                {activeVersionLabel && (
                  <span data-testid="document-preview-version-label" className="truncate font-medium text-foreground/80">
                    · {activeVersionLabel}
                  </span>
                )}
                {isRefreshingCopy && (
                  <span data-testid="document-preview-refreshing" role="status" aria-live="polite" className="inline-flex items-center gap-1 text-foreground/75">
                    <ThinkingIndicator size="xs" label="Actualizando copia" />
                    Actualizando copia…
                  </span>
                )}
              </div>
            )}
          </div>
        </div>
        {inlineToolbar && toolbarSlot}
        {isOverlay ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" className="h-11 w-11 shrink-0 rounded-full" title="Más opciones" aria-label="Más opciones del documento">
                <MoreHorizontal className="h-5 w-5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-44" style={previewMenuLayer}>
              {original && copyAction && <DropdownMenuItem data-testid="preview-edit-copy" onSelect={() => copyAction.open(original)}>
                <FilePenLine className="mr-2 h-4 w-4" />{copyAction.label}
              </DropdownMenuItem>}
              <DropdownMenuItem onSelect={download} disabled={isDownloading || !!problem}>
                <Download className="mr-2 h-4 w-4" />{isDownloading ? "Descargando…" : "Descargar"}
              </DropdownMenuItem>
              {originalVersion && (
                <DropdownMenuItem onSelect={() => setViewingOriginal((value) => !value)}>
                  <RotateCw className="mr-2 h-4 w-4" />
                  {viewingOriginal ? "Ver copia actualizada" : "Ver original conservado"}
                </DropdownMenuItem>
              )}
              {state.kind === "text" && (
                <DropdownMenuItem onSelect={() => { void copyText() }}>
                  <Copy className="mr-2 h-4 w-4" />Copiar texto
                </DropdownMenuItem>
              )}
              <DropdownMenuItem onSelect={openInNewTab} disabled={!!problem}>
                <ExternalLink className="mr-2 h-4 w-4" />Abrir en una pestaña
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          <div className={cn("flex shrink-0 items-center justify-end gap-1", inlineToolbar && "col-start-3 justify-self-end")}>
            {originalVersion && (
              <button
                type="button"
                data-testid="document-preview-version-toggle"
                onClick={() => setViewingOriginal((value) => !value)}
                title={viewingOriginal ? "Volver a la copia actualizada" : "Comparar con el original conservado"}
                className="mr-1 inline-flex h-8 items-center rounded-full border border-white/60 bg-white/68 px-2.5 text-xs font-medium text-zinc-700 shadow-[inset_0_1px_0_rgba(255,255,255,0.8)] backdrop-blur-xl transition-colors hover:bg-white/90 hover:text-zinc-950 dark:border-white/10 dark:bg-white/10 dark:text-zinc-200 dark:hover:bg-white/16"
              >
                {viewingOriginal ? "Ver copia actualizada" : "Ver original"}
              </button>
            )}
            {state.kind === "text" && (
              <Button variant="ghost" size="icon" onClick={copyText} data-testid="ppt-btn-copy" className={previewIconButtonClass} title={textCopied ? "Copiado" : "Copiar texto"} aria-label={textCopied ? "Texto copiado" : "Copiar texto"}>
                {textCopied ? <Check className="h-4 w-4 text-emerald-600" /> : <Copy className="h-4 w-4" />}
              </Button>
            )}
            {original && copyAction && <Button variant="ghost" size="icon" onClick={() => copyAction.open(original)}
              className={previewIconButtonClass} title={copyAction.label} aria-label={copyAction.label} data-testid="preview-edit-copy">
              <FilePenLine className="h-4 w-4" />
            </Button>}
            <Button variant="ghost" size="icon" onClick={download} disabled={isDownloading || !!problem} data-testid="ppt-btn-download" className={previewIconButtonClass} title={isDownloading ? "Descargando" : "Descargar"} aria-label={isDownloading ? "Descargando" : "Descargar"}>
              {isDownloading ? <ThinkingIndicator size="sm" /> : <Download className="h-4 w-4" />}
            </Button>
            <Button variant="ghost" size="icon" onClick={toggleFullscreen} disabled={!!problem && !isFullscreen} data-testid="ppt-btn-fullscreen" className={previewIconButtonClass} title={isFullscreen ? "Salir de pantalla completa" : "Pantalla completa"} aria-label={isFullscreen ? "Salir de pantalla completa" : "Ver en pantalla completa"}>
              {isFullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
            </Button>
            <Button variant="ghost" size="icon" onClick={onClose} data-testid="ppt-btn-close" className={previewIconButtonClass} title="Cerrar" aria-label="Cerrar previsualización">
              <X className="h-4 w-4" />
            </Button>
          </div>
        )}
      </div>
      {!inlineToolbar && toolbarSlot}
    </div>
  )

  const body = (
    <>
      <div
        ref={scrollRef}
        className={cn(
          "scroll-contain min-h-0 flex-1 bg-[linear-gradient(180deg,rgba(250,250,250,0.9),rgba(244,246,248,0.78))] dark:bg-[linear-gradient(180deg,rgba(24,24,27,0.95),rgba(9,9,11,0.96))]",
          pdfPreviewAttachment || state.kind === "spreadsheet" || state.kind === "statistical" ? "overflow-hidden" : "overflow-auto",
        )}
      >
        {state.kind === "loading" && (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-sm text-muted-foreground" role="status" aria-live="polite">
            <div className="mx-auto w-full max-w-[28rem] space-y-3 rounded-sm bg-card/80 p-10 shadow-md ring-1 ring-border/30">
              <div className="h-5 w-1/2 animate-pulse rounded bg-muted" />
              <div className="h-3 w-full animate-pulse rounded bg-muted" />
              <div className="h-3 w-[92%] animate-pulse rounded bg-muted" />
              <div className="h-3 w-[88%] animate-pulse rounded bg-muted" />
              <div className="h-3 w-2/5 animate-pulse rounded bg-muted" />
            </div>
            <div className="flex items-center gap-2">
              <ThinkingIndicator size="sm" />
              <span>{state.message || PREVIEW_LOADING_LABEL}</span>
              {!previewGate.ready && previewGate.progress > 0 && (
                <span className="tabular-nums">{Math.round(previewGate.progress)}%</span>
              )}
            </div>
          </div>
        )}

        {pdfPreviewAttachment && (
          <div className="h-full min-h-0 w-full bg-white dark:bg-zinc-900">
            <PdfRenderer a={pdfPreviewAttachment} toolbarContainer={toolbarContainer} compactToolbar={inlineToolbar} />
          </div>
        )}

        {state.kind === "spreadsheet" && <SpreadsheetPreview buffer={state.buffer} visualPreview={
          <div className="h-[70vh] min-h-96">
            <ServerConvertedPdfRenderer a={spreadsheetVisualAttachment} previewUrl={spreadsheetPdfUrl}
              toolbarContainer={toolbarContainer} compactToolbar={inlineToolbar}
              fallback={<p role="status" className="p-4 text-sm">No se pudo mostrar la vista con gráficas y objetos. Las celdas siguen disponibles; descarga el archivo para verlo completo.</p>} />
          </div>
        } />}
        {state.kind === "statistical" && <StatisticalDataPreview loadPage={loadStatisticalPage} />}

        {state.kind === "svg" && (
          <div className="flex min-h-full items-center justify-center p-6" style={previewZoomStyle}>
            {/* eslint-disable-next-line @next/next/no-img-element -- SVG preview from blob URL (user-generated artifact); next/image cannot fetch blob: URIs */}
            <img src={previewUrl} alt={filename} className="max-h-full max-w-full rounded-xl bg-white dark:bg-zinc-800 shadow-sm" />
          </div>
        )}

        {state.kind === "iframeHtml" && (
          <iframe
            srcDoc={state.html}
            className="h-full w-full border-0 bg-white dark:bg-zinc-900"
            style={previewZoomStyle}
            title={`Vista previa ${filename}`}
            sandbox=""
          />
        )}

        {state.kind === "docxNative" && (
          <div
            className="relative min-h-full bg-[#262626] px-[clamp(1.5rem,8vw,6rem)] py-8"
            style={previewZoomStyle}
          >
            <div ref={docxStyleRef} className="contents" aria-hidden="true" />
            <div ref={docxRootRef} className="sira-document-preview-docx min-h-[42rem]" />
            {!docxNativeReady && (
              <div className="absolute inset-0 flex items-center justify-center bg-[#262626]/80 text-sm text-white/75 backdrop-blur-sm">
                <div className="flex items-center gap-2 rounded-full border border-white/15 bg-white/10 px-3 py-2 shadow-sm">
                  <ThinkingIndicator size="sm" />
                  Renderizando documento…
                </div>
              </div>
            )}
          </div>
        )}

        {state.kind === "html" && (
          <div className="px-4 pb-6 pt-6 md:px-6 md:pt-8" style={previewZoomStyle}>
            <div dangerouslySetInnerHTML={{ __html: state.html }} />
          </div>
        )}

        {state.kind === "text" && (
          <TextFilePreview
            text={state.text}
            truncated={state.truncated}
            filename={filename}
            style={previewZoomStyle}
            copied={textCopied}
            onCopy={() => { void copyText() }}
          />
        )}

        {(state.kind === "unsupported" || state.kind === "error") && (
          <div className="flex h-full items-center justify-center p-6">
            <div className="max-w-md rounded-lg border border-border bg-background p-6 text-center shadow-sm">
              <AlertCircle className="mx-auto mb-3 h-8 w-8 text-muted-foreground" />
              <p className="mb-1 font-medium">
                {state.kind === "error" ? "No se pudo previsualizar" : "Vista previa no disponible"}
              </p>
              <p className="mb-4 text-sm text-muted-foreground" role="alert">{problem ? <VersionNotice problem={problem} />
                : state.kind === "error" ? friendlyPreviewError(state.message) : state.message}</p>
              <div className="flex items-center justify-center gap-2">
                {state.kind === "error" && (!problem || problem === "versionUnavailable") && (
                  <Button size="sm" variant="outline" onClick={() => setReloadKey((key) => key + 1)} data-testid="document-preview-retry">
                    <RotateCw className="mr-1.5 h-4 w-4" />
                    Reintentar
                  </Button>
                )}
                {!problem && <Button size="sm" onClick={download}>
                  <Download className="mr-1.5 h-4 w-4" />
                  Descargar archivo
                </Button>}
              </div>
            </div>
          </div>
        )}
      </div>



    </>
  )

  const shell = (
    <div
      ref={overlayRef}
      role={isOverlay ? "dialog" : "region"}
      aria-modal={isOverlay ? true : undefined}
      aria-label={filename}
      tabIndex={-1}
      data-testid="document-preview-shell"
      data-presentation={isOverlay ? "mobile-overlay" : "desktop-split"}
      className={cn(
        "relative flex min-w-0 flex-col overflow-hidden bg-background",
        isOverlay
          ? "fixed inset-0 h-[100dvh] w-full pb-[env(safe-area-inset-bottom)]"
          : "h-full w-full",
      )}
    >
      {isOverlay && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-zinc-900/45 backdrop-blur-sm"
        />
      )}
      <div className={cn("relative flex min-h-0 flex-1 flex-col", isOverlay && "bg-background")}>
        {header}
        {body}
      </div>
    </div>
  )

  return isOverlay ? <PreviewOverlay onClose={onClose}>{shell}</PreviewOverlay> : shell
}

async function copyPlainText(value: string): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText && window.isSecureContext) {
      await navigator.clipboard.writeText(value)
      return true
    }
  } catch {
    // fall through to the textarea fallback (Safari without user gesture, iframes)
  }
  try {
    const area = document.createElement("textarea")
    area.value = value
    area.setAttribute("readonly", "")
    area.style.position = "fixed"
    area.style.opacity = "0"
    document.body.appendChild(area)
    area.select()
    const ok = document.execCommand("copy")
    area.remove()
    return ok
  } catch {
    return false
  }
}

function TextFilePreview({
  text,
  truncated,
  filename,
  style,
  copied,
  onCopy,
}: {
  text: string
  truncated: boolean
  filename: string
  style: React.CSSProperties
  copied: boolean
  onCopy: () => void
}) {
  const lines = React.useMemo(() => {
    const visible = truncated ? text.slice(0, MAX_TEXT_PREVIEW_CHARS) : text
    const split = visible.split("\n")
    if (split.length > 1 && split[split.length - 1] === "") split.pop()
    return split
  }, [text, truncated])
  const gutterCh = String(lines.length).length + 1

  return (
    <div className="px-3 pb-6 pt-4 md:px-5 md:pt-6" style={style} data-testid="document-preview-text">
      <div className="overflow-hidden rounded-xl border border-zinc-200 bg-zinc-50 shadow-sm dark:border-white/10 dark:bg-zinc-900">
        <div className="flex h-11 items-center justify-between gap-3 border-b border-zinc-200 pl-4 pr-2 text-xs text-zinc-500 dark:border-white/10 dark:text-zinc-400">
          <span className="min-w-0 truncate font-mono">{filename}</span>
          <div className="flex shrink-0 items-center gap-2">
            <span className="tabular-nums">
              {lines.length.toLocaleString("es")} {lines.length === 1 ? "línea" : "líneas"}
            </span>
            <button
              type="button"
              onClick={onCopy}
              data-testid="document-preview-text-copy"
              aria-label={copied ? "Texto copiado" : "Copiar todo el texto"}
              className="inline-flex h-7 items-center gap-1.5 rounded-md border border-zinc-200 bg-white px-2.5 text-xs font-medium text-zinc-700 shadow-sm transition-colors hover:bg-zinc-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:border-white/10 dark:bg-zinc-800 dark:text-zinc-100 dark:hover:bg-zinc-700"
            >
              {copied ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
              {copied ? "Copiado" : "Copiar"}
            </button>
          </div>
        </div>
        <pre
          aria-label={`Contenido de ${filename}`}
          className="m-0 overflow-x-auto py-3 font-mono text-[13px] leading-6 text-zinc-800 dark:text-zinc-100"
        >
          <code className="block">
            {lines.map((line, index) => (
              <span key={index} className="flex hover:bg-zinc-200/50 dark:hover:bg-white/5">
                <span
                  aria-hidden="true"
                  className="sticky left-0 shrink-0 select-none bg-zinc-50 pr-4 text-right text-zinc-400 dark:bg-zinc-900 dark:text-zinc-500"
                  style={{ width: `${gutterCh + 2}ch`, paddingLeft: "1ch" }}
                >
                  {index + 1}
                </span>
                <span className="min-w-0 flex-1 whitespace-pre-wrap break-words pr-4">{line || "\u00A0"}</span>
              </span>
            ))}
          </code>
        </pre>
        {truncated && (
          <p className="border-t border-zinc-200 px-4 py-2 text-xs text-zinc-500 dark:border-white/10 dark:text-zinc-400">
            Vista previa recortada. Descarga el archivo para verlo completo.
          </p>
        )}
      </div>
    </div>
  )
}

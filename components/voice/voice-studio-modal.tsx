"use client"

/**
 * Sira Voz — Estudio de voz (VoiceStudio, open source, 100 % local, gratis).
 *
 * Inline voice workspace; the remaining studio tools retain their dialog:
 *   Mis voces   → clone a voice from a 10–20 s recording/upload, audition it,
 *                 pick it for the Voz composer mode
 *   Doblar      → dub a video/audio into another language (auto-clones the
 *                 original speakers or uses one of your voices)
 *   Transcribir → speech-to-text with timestamps (+ SRT)
 *   Audiolibro  → chapterized M4B/MP3 from pasted text or .txt/.md/.epub/.pdf
 *   Trabajos    → progress + results of long jobs (they also land in the chat)
 *
 * Everything talks to /api/voice-studio/* through apiClient (Bearer auth).
 */

import * as React from "react"
import {
  AudioLines,
  X,
  Circle,
  ThumbsUp,
  FilePlus2,
  VolumeX,
  BookAudio,
  Check,
  ChevronDown,
  Clapperboard,
  Copy,
  Download,
  FileAudio,
  ListChecks,
  Loader2,
  MessageSquareText,
  Mic,
  Pause,
  Play,
  RefreshCw,
  Sparkles,
  Square,
  Trash2,
  Upload,
} from "lucide-react"
import { toast } from "sonner"

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { Progress } from "@/components/ui/progress"
import { apiClient, type VoiceStudioJob, type VoiceStudioStatus, type VoiceStudioVoice } from "@/lib/api"
import { useVoices, resetVoices } from "@/hooks/use-voices"
import { writeText as copyTextSafe } from "@/lib/native/clipboard"
import { SIRA_VOZ_LABEL, SIRA_VOZ_TAGLINE } from "@/lib/chat/media-composer-config"
import { analyzeAudioBlob, type SampleLab } from "@/lib/voice/sample-lab"
import { cn } from "@/lib/utils"

export type VoiceStudioTab = "voices" | "dub" | "transcribe" | "audiobook" | "jobs"

export interface VoiceStudioChatFile {
  id: string
  name: string
  mimeType: string | null
  size?: number | null
}

export interface VoiceStudioModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  initialTab?: VoiceStudioTab
  selectedVoiceId: string | null
  onSelectVoice: (voice: { id: string; name: string } | null) => void
  language: string
  languageOptions: readonly string[]
  catalogVoiceId?: string | null
  onSelectCatalogVoice?: (id: string, name: string) => void
  /** Files already attached in this chat (big media goes through the chunked upload). */
  chatFiles?: VoiceStudioChatFile[]
  /** Returns the chat the results should be posted to (creating one if needed). */
  ensureChatId?: () => Promise<string | null>
  onJobFinished?: (job: VoiceStudioJob) => void
  onInsertText?: (text: string) => void
}

const TABS: Array<{ id: VoiceStudioTab; label: string; icon: React.ComponentType<{ className?: string }>; hint: string }> = [
  { id: "voices", label: "Mis voces", icon: Mic, hint: "Clona tu voz en segundos" },
  { id: "dub", label: "Doblar", icon: Clapperboard, hint: "Vídeos y audios a otro idioma" },
  { id: "transcribe", label: "Transcribir", icon: FileAudio, hint: "Texto con tiempos y SRT" },
  { id: "audiobook", label: "Audiolibro", icon: BookAudio, hint: "Libros narrados por capítulos" },
  { id: "jobs", label: "Trabajos", icon: ListChecks, hint: "Progreso y descargas" },
]

const LANGUAGE_LABELS: Record<string, string> = {
  English: "Inglés",
  Spanish: "Español",
  German: "Alemán",
  French: "Francés",
  Portuguese: "Portugués",
  Italian: "Italiano",
  Afrikaans: "Afrikáans",
  Arabic: "Árabe",
  Armenian: "Armenio",
  Assamese: "Asamés",
  Azerbaijani: "Azerí",
  Belarusian: "Bielorruso",
  Bengali: "Bengalí",
  Chinese: "Chino",
  Japanese: "Japonés",
  Korean: "Coreano",
  Russian: "Ruso",
  Dutch: "Neerlandés",
  Polish: "Polaco",
  Turkish: "Turco",
  Hindi: "Hindi",
  Catalan: "Catalán",
  Quechua: "Quechua",
  Auto: "Automático",
}

// Languages the local (zero-cost) NLLB translator inside VoiceStudio handles.
const DUB_TARGET_LANGUAGES = ["Spanish", "English", "Portuguese", "French", "German", "Italian", "Chinese", "Japanese", "Korean", "Arabic", "Russian", "Dutch", "Polish", "Turkish", "Hindi", "Indonesian", "Vietnamese", "Thai", "Swedish", "Ukrainian"] as const

const MAX_RECORD_SECONDS = 20
const MB = 1024 * 1024
const VOICE_RAIL = "md:w-[320px]"
const CLONE_SCRIPT =
  "Hola, esta es mi voz. Voy a leer despacio, con mi tono de siempre, para que el clon salga fiel. El cielo está despejado, el café está caliente y hoy empiezo un proyecto nuevo."

const TEST_SPEEDS = [
  { id: "pausada", label: "Pausada", speed: 0.85 },
  { id: "natural", label: "Natural", speed: 1 },
  { id: "agil", label: "Ágil", speed: 1.25 },
] as const

/** Media URLs come back as `/api/...` paths; resolve them against the backend root like the artifact players do. */
function resolveMediaUrl(downloadUrl?: string | null): string | null {
  if (!downloadUrl) return null
  if (/^https?:\/\//i.test(downloadUrl)) return downloadUrl
  const root = String(apiClient.apiBaseURL || "").replace(/\/api$/, "")
  return `${root}${downloadUrl}`
}

function languageLabel(name: string): string {
  return LANGUAGE_LABELS[name] || name
}

function formatBytes(bytes?: number | null): string {
  const n = Number(bytes) || 0
  if (n >= 1024 * MB) return `${(n / (1024 * MB)).toFixed(2)} GB`
  if (n >= MB) return `${(n / MB).toFixed(1)} MB`
  if (n >= 1024) return `${Math.round(n / 1024)} KB`
  return `${n} B`
}

function formatClock(seconds?: number | null): string {
  const total = Math.max(0, Math.round(Number(seconds) || 0))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`
}

function isActiveJob(job: VoiceStudioJob | null | undefined): boolean {
  return Boolean(job && (job.status === "queued" || job.status === "running"))
}

function jobStatusLabel(job: VoiceStudioJob): string {
  switch (job.status) {
    case "queued": return "En cola"
    case "running": return job.stage ? job.stage.charAt(0).toUpperCase() + job.stage.slice(1) : "En proceso"
    case "done": return "Listo"
    case "failed": return "Error"
    case "cancelled": return "Cancelado"
    default: return job.status
  }
}

function errorMessage(err: unknown, fallback: string): string {
  const message = (err as { message?: string })?.message
  return typeof message === "string" && message.trim() ? message : fallback
}

function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 2000)
}

// ── Shared chrome ─────────────────────────────────────────────────────────

const FIELD_CLASS = "h-10 rounded-xl border-zinc-200 bg-white text-[13px] text-zinc-900 shadow-none focus-visible:ring-zinc-900/15 dark:border-white/12 dark:bg-zinc-900 dark:text-white"
const SELECT_CLASS = cn(FIELD_CLASS, "w-full appearance-none px-3 pr-8 outline-none")
const PRIMARY_BUTTON = "h-10 rounded-full bg-zinc-950 px-4 text-[13px] font-semibold text-white hover:bg-zinc-800 disabled:opacity-50 dark:bg-white dark:text-zinc-950 dark:hover:bg-zinc-200"
const SECONDARY_BUTTON = "h-9 rounded-full border border-zinc-200 bg-white px-3 text-[12.5px] font-medium text-zinc-800 hover:bg-zinc-50 disabled:opacity-50 dark:border-white/12 dark:bg-zinc-900 dark:text-white dark:hover:bg-zinc-800"
const CARD_CLASS = "rounded-2xl border border-zinc-200/90 bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)] dark:border-white/10 dark:bg-zinc-900/70"

function NativeSelect({ value, onChange, options, className, "aria-label": ariaLabel }: {
  value: string
  onChange: (value: string) => void
  options: Array<{ value: string; label: string }>
  className?: string
  "aria-label"?: string
}) {
  return (
    <div className="relative">
      <select
        aria-label={ariaLabel}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={cn(SELECT_CLASS, className)}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>{option.label}</option>
        ))}
      </select>
      <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[11px] text-zinc-500">▾</span>
    </div>
  )
}

function SectionTitle({ icon: Icon, title, subtitle }: { icon: React.ComponentType<{ className?: string }>; title: string; subtitle: string }) {
  return (
    <div className="mb-3 flex items-start gap-3">
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-zinc-950 text-white dark:bg-white dark:text-zinc-950">
        <Icon className="h-4 w-4" />
      </span>
      <div className="min-w-0">
        <h3 className="text-[15px] font-semibold leading-tight text-zinc-950 dark:text-white">{title}</h3>
        <p className="text-[12.5px] text-zinc-500 dark:text-white/60">{subtitle}</p>
      </div>
    </div>
  )
}

function FilePicker({ accept, file, onFile, hint, chatFiles, chatFileId, onChatFile, disabled }: {
  accept: string
  file: File | null
  onFile: (file: File | null) => void
  hint: string
  chatFiles?: VoiceStudioChatFile[]
  chatFileId?: string
  onChatFile?: (id: string) => void
  disabled?: boolean
}) {
  const inputRef = React.useRef<HTMLInputElement | null>(null)
  return (
    <div className="space-y-2">
      <div
        className={cn(
          "flex flex-col items-center justify-center gap-1.5 rounded-2xl border border-dashed border-zinc-300 bg-zinc-50/70 px-4 py-5 text-center transition-colors dark:border-white/15 dark:bg-white/[0.03]",
          !disabled && "cursor-pointer hover:border-zinc-400 hover:bg-zinc-50 dark:hover:bg-white/[0.05]",
        )}
        role="button"
        tabIndex={0}
        onClick={() => !disabled && inputRef.current?.click()}
        onKeyDown={(e) => { if ((e.key === "Enter" || e.key === " ") && !disabled) inputRef.current?.click() }}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => { e.preventDefault(); const dropped = e.dataTransfer.files?.[0]; if (dropped && !disabled) onFile(dropped) }}
      >
        <Upload className="h-5 w-5 text-zinc-500" />
        {file ? (
          <p className="text-[13px] font-medium text-zinc-900 dark:text-white">{file.name} <span className="font-normal text-zinc-500">· {formatBytes(file.size)}</span></p>
        ) : (
          <p className="text-[13px] font-medium text-zinc-900 dark:text-white">Arrastra un archivo o haz clic para elegirlo</p>
        )}
        <p className="text-[11.5px] text-zinc-500 dark:text-white/55">{hint}</p>
        <input ref={inputRef} type="file" accept={accept} className="hidden" onChange={(e) => onFile(e.target.files?.[0] || null)} />
      </div>
      {chatFiles && chatFiles.length > 0 && onChatFile && (
        <div className="flex items-center gap-2">
          <span className="text-[11.5px] text-zinc-500 dark:text-white/55">o usa un adjunto del chat</span>
          <div className="min-w-0 flex-1">
            <NativeSelect
              aria-label="Archivo adjunto del chat"
              value={chatFileId || ""}
              onChange={(id) => { onChatFile(id); if (id) onFile(null) }}
              options={[{ value: "", label: "— ninguno —" }, ...chatFiles.map((f) => ({ value: f.id, label: `${f.name}${f.size ? ` · ${formatBytes(f.size)}` : ""}` }))]}
              className="h-9"
            />
          </div>
        </div>
      )}
    </div>
  )
}

function useBlobAudio() {
  const audioRef = React.useRef<HTMLAudioElement | null>(null)
  const urlRef = React.useRef<string | null>(null)
  const [playingKey, setPlayingKey] = React.useState<string | null>(null)
  const stop = React.useCallback(() => {
    if (audioRef.current) {
      audioRef.current.pause()
      audioRef.current = null
    }
    if (urlRef.current) {
      URL.revokeObjectURL(urlRef.current)
      urlRef.current = null
    }
    setPlayingKey(null)
  }, [])
  const play = React.useCallback((key: string, blob: Blob) => {
    stop()
    const url = URL.createObjectURL(blob)
    const audio = new Audio(url)
    urlRef.current = url
    audioRef.current = audio
    audio.onended = () => stop()
    audio.onerror = () => stop()
    setPlayingKey(key)
    void audio.play().catch(() => stop())
  }, [stop])
  React.useEffect(() => stop, [stop])
  return { play, stop, playingKey }
}

function verdictLabel(verdict: SampleLab["verdict"]): string {
  if (verdict === "excelente") return "Excelente"
  if (verdict === "usable") return "Usable"
  return "Débil"
}

function formatVoiceDate(iso?: string | null): string {
  const time = Date.parse(iso || "")
  if (!Number.isFinite(time)) return ""
  return new Intl.DateTimeFormat("es", { day: "numeric", month: "short" }).format(new Date(time))
}

function SampleWaveform({ peaks }: { peaks: number[] }) {
  return (
    <div className="flex h-12 items-end gap-px" aria-hidden="true">
      {peaks.map((peak, index) => (
        <span
          key={index}
          className="min-w-0 flex-1 rounded-sm bg-zinc-900 dark:bg-white"
          style={{ height: `${Math.max(8, Math.round(peak * 100))}%` }}
        />
      ))}
    </div>
  )
}

function SampleLabCard({ lab }: { lab: SampleLab }) {
  const metrics = [
    { label: "Nivel", value: lab.peak <= 0 ? "—" : `${Math.round(lab.peak * 100)}%` },
    { label: "Silencio", value: `${Math.round(lab.silenceRatio * 100)}%` },
    { label: "Voz", value: `${Math.round(lab.voicedRatio * 100)}%` },
  ]
  return (
    <div data-testid="voice-sample-lab" className="mt-3 rounded-2xl border border-zinc-200 bg-white p-3 dark:border-white/12 dark:bg-zinc-950">
      <div className="mb-2 flex items-baseline justify-between gap-3">
        <p className="text-[13px] font-semibold text-zinc-950 dark:text-white">Laboratorio de la muestra</p>
        <p className="text-[12px] tabular-nums text-zinc-600 dark:text-white/70">
          {lab.score}/100 · {verdictLabel(lab.verdict)}
        </p>
      </div>
      <SampleWaveform peaks={lab.peaks} />
      <dl className="mt-3 grid grid-cols-3 gap-2">
        {metrics.map((metric) => (
          <div key={metric.label} className="rounded-xl bg-zinc-50 px-2 py-1.5 dark:bg-white/[0.04]">
            <dt className="text-[11px] text-zinc-500 dark:text-white/55">{metric.label}</dt>
            <dd className="text-[13px] font-semibold tabular-nums text-zinc-950 dark:text-white">{metric.value}</dd>
          </div>
        ))}
      </dl>
      <ul className="mt-2 space-y-1">
        {lab.notes.map((note) => (
          <li key={note} className="text-[12px] leading-5 text-zinc-600 dark:text-white/70">{note}</li>
        ))}
      </ul>
      {lab.verdict === "débil" && (
        <p className="mt-2 text-[12px] leading-5 text-zinc-500 dark:text-white/55">
          Puedes crear la voz igual. Una toma más limpia suena más fiel.
        </p>
      )}
    </div>
  )
}

// ── Clon profesional (ElevenLabs PVC, oficial) ──────────────────────────────
// Réplica de la tarjeta "Clon de voz profesional": al menos 30 minutos de
// audio limpio, ~5 minutos de entrenamiento y verificación de identidad cuando
// ElevenLabs la exige. La voz entrenada aparece sola en el catálogo Voz del
// composer (GET /elevenlabs/voices la incluye), sin cableado extra.

const PVC_REQUIRED_SECONDS = 30 * 60
const PVC_MAX_FILES = 10
const PVC_MAX_BYTES = 25 * 1024 * 1024
const PVC_POLL_MS = 15000

const PVC_LANGUAGE_CODES: Record<string, string> = {
  English: "en",
  Spanish: "es",
  German: "de",
  French: "fr",
  Portuguese: "pt",
  Italian: "it",
  Dutch: "nl",
  Polish: "pl",
  Turkish: "tr",
  Hindi: "hi",
  Arabic: "ar",
  Russian: "ru",
  Chinese: "zh",
  Japanese: "ja",
  Korean: "ko",
  Catalan: "ca",
  Indonesian: "id",
  Vietnamese: "vi",
  Thai: "th",
  Swedish: "sv",
  Ukrainian: "uk",
}

function pvcLanguageCode(language: string): string {
  return PVC_LANGUAGE_CODES[language] || language.slice(0, 2).toLowerCase() || "es"
}

function loadElementDurationSeconds(file: File): Promise<number> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file)
    // Fail-closed: createObjectURL only ever mints blob: URLs; never feed
    // anything else into a media sink (js/xss-through-dom).
    if (!url.startsWith("blob:")) {
      URL.revokeObjectURL(url)
      resolve(0)
      return
    }
    const el = document.createElement("audio")
    el.preload = "metadata"
    let settled = false
    const done = (value: number) => {
      if (settled) return
      settled = true
      window.clearTimeout(timeout)
      el.onloadedmetadata = null
      el.onerror = null
      el.removeAttribute("src")
      el.load()
      URL.revokeObjectURL(url)
      resolve(value)
    }
    const timeout = window.setTimeout(() => done(0), 10000)
    el.onloadedmetadata = () => done(Number.isFinite(el.duration) ? el.duration : 0)
    el.onerror = () => done(0)
    el.src = url
  })
}

function loadAudioDurationSeconds(file: File): Promise<number> {
  // Audio files decode without any DOM URL sink; only video containers fall
  // back to the guarded media element above.
  if (/^audio\//.test(file.type) || /\.(mp3|wav|m4a|aac|ogg|oga|opus|flac|webm|wma)$/i.test(file.name)) {
    return (async () => {
      try {
        const buf = await file.arrayBuffer()
        const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
        if (!Ctor) return 0
        const ctx = new Ctor()
        try {
          const decoded = await ctx.decodeAudioData(buf)
          return Number.isFinite(decoded.duration) ? decoded.duration : 0
        } finally {
          await ctx.close().catch(() => {})
        }
      } catch {
        return 0
      }
    })()
  }
  return loadElementDurationSeconds(file)
}

function pvcTrainingState(data: Record<string, unknown> | null | undefined): string {
  const fineTuning = (data?.fine_tuning ?? null) as { state?: unknown } | null
  const state = fineTuning?.state
  if (typeof state === "string") return state
  if (state && typeof state === "object") {
    const values = Object.values(state as Record<string, unknown>).map(String)
    if (values.includes("failed")) return "failed"
    if (values.length > 0 && values.every((v) => v === "fine_tuned")) return "fine_tuned"
    if (values.includes("fine_tuning")) return "fine_tuning"
    if (values.includes("queued")) return "queued"
    if (values.includes("delayed")) return "delayed"
    return values[0] || "unknown"
  }
  const status = (data as { status?: unknown } | null)?.status
  return typeof status === "string" ? status : "unknown"
}

function pvcStateLabel(state: string): string {
  switch (state) {
    case "queued": return "En cola"
    case "fine_tuning": return "Entrenando"
    case "fine_tuned": return "Lista"
    case "failed": return "Error"
    case "delayed": return "En espera"
    case "not_started": return "Sin iniciar"
    default: return state
  }
}

type PvcPhase = "datos" | "entrenando" | "lista"

function ProfessionalVoicePanel({ language, languageOptions }: {
  language: string
  languageOptions: readonly string[]
}) {
  const [name, setName] = React.useState("")
  const [voiceLanguage, setVoiceLanguage] = React.useState(language || "Spanish")
  const [files, setFiles] = React.useState<File[]>([])
  const [durations, setDurations] = React.useState<number[]>([])
  const [phase, setPhase] = React.useState<PvcPhase>("datos")
  const [pvcVoiceId, setPvcVoiceId] = React.useState<string | null>(null)
  const [trainState, setTrainState] = React.useState("not_started")
  const [needsVerification, setNeedsVerification] = React.useState(false)
  const [verifying, setVerifying] = React.useState(false)
  const [working, setWorking] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const inputRef = React.useRef<HTMLInputElement | null>(null)

  const totalSeconds = durations.reduce((acc, d) => acc + (Number(d) || 0), 0)
  const meetsMinimum = totalSeconds >= PVC_REQUIRED_SECONDS

  const addFiles = async (incoming: FileList | File[] | null) => {
    if (!incoming || working || phase !== "datos") return
    const room = Math.max(0, PVC_MAX_FILES - files.length)
    const picked = Array.from(incoming).slice(0, room)
    const accepted: File[] = []
    for (const file of picked) {
      const okType = /^(audio|video)\//.test(file.type)
        || /\.(mp3|wav|m4a|aac|ogg|oga|opus|flac|webm|mp4|mov|mkv|m4v|mpeg|mpg|wma|3gp)$/i.test(file.name)
      if (!okType) {
        toast.error(`«${file.name}» no es audio o vídeo`)
        continue
      }
      if (file.size > PVC_MAX_BYTES) {
        toast.error(`«${file.name}» supera los 25 MB`)
        continue
      }
      accepted.push(file)
    }
    if (accepted.length === 0) return
    const next = [...files, ...accepted].slice(0, PVC_MAX_FILES)
    setFiles(next)
    setDurations(await Promise.all(next.map(loadAudioDurationSeconds)))
  }

  const removeFile = async (index: number) => {
    const next = files.filter((_, i) => i !== index)
    setFiles(next)
    setDurations(await Promise.all(next.map(loadAudioDurationSeconds)))
  }

  const startTraining = async () => {
    if (!name.trim()) {
      toast.error("Ponle un nombre a la voz")
      return
    }
    if (!meetsMinimum) {
      toast.error("Se requieren 30 minutos de audio")
      return
    }
    setWorking(true)
    setError(null)
    try {
      const created = await apiClient.createElevenLabsPvcVoice({ name: name.trim(), language: pvcLanguageCode(voiceLanguage) })
      const id = String(created?.voice_id || "")
      if (!id) throw new Error("ElevenLabs no devolvió voice_id")
      setPvcVoiceId(id)
      await apiClient.uploadElevenLabsPvcSamples(id, files)
      await apiClient.trainElevenLabsPvcVoice(id)
      setTrainState("queued")
      setPhase("entrenando")
      toast.success("Entrenamiento iniciado. Tarda unos 5 minutos.")
    } catch (err) {
      setError(errorMessage(err, "No se pudo iniciar el clon profesional"))
    } finally {
      setWorking(false)
    }
  }

  React.useEffect(() => {
    if (phase !== "entrenando" || !pvcVoiceId) return
    let cancelled = false
    let timer: number | null = null
    const poll = async () => {
      try {
        const data = await apiClient.getElevenLabsPvcVoice(pvcVoiceId)
        if (cancelled) return
        const state = pvcTrainingState(data)
        setTrainState(state)
        setNeedsVerification(Boolean((data as { requires_verification?: unknown })?.requires_verification))
        if (state === "fine_tuned") {
          setPhase("lista")
          resetVoices()
          toast.success("Voz profesional lista. Búscala en el catálogo Voz.")
        } else if (state === "failed") {
          setError("El entrenamiento falló en ElevenLabs. Revisa las muestras e inténtalo de nuevo.")
        } else {
          timer = window.setTimeout(poll, PVC_POLL_MS)
        }
      } catch (err) {
        if (!cancelled) setError(errorMessage(err, "No se pudo consultar el estado"))
      }
    }
    void poll()
    return () => {
      cancelled = true
      if (timer) window.clearTimeout(timer)
    }
  }, [phase, pvcVoiceId])

  const copyVoiceId = async () => {
    if (!pvcVoiceId) return
    const result = await copyTextSafe(pvcVoiceId)
    if (result?.ok) toast.success("voice_id copiado")
    else toast.error("No se pudo copiar")
  }

  const requestVerification = async () => {
    if (!pvcVoiceId) return
    setVerifying(true)
    try {
      await apiClient.requestElevenLabsPvcVerification(pvcVoiceId)
      toast.success("Verificación solicitada. Revisa tu correo de ElevenLabs.")
    } catch (err) {
      toast.error(errorMessage(err, "No se pudo solicitar la verificación"))
    } finally {
      setVerifying(false)
    }
  }

  const languageChoices = languageOptions.map((l) => ({ value: l, label: languageLabel(l) }))

  if (phase !== "datos") {
    const training = phase === "entrenando"
    return (
      <div className={CARD_CLASS}>
        <SectionTitle
          icon={Mic}
          title={training ? "Clon profesional en entrenamiento" : "Voz profesional lista"}
          subtitle="ElevenLabs entrena tu réplica (~5 minutos). Puedes cerrar; la voz queda en tu cuenta."
        />
        <div className="flex items-center gap-2 text-[13px] font-semibold text-zinc-900 dark:text-white">
          {training && trainState !== "failed" && <Loader2 className="h-4 w-4 animate-spin" />}
          {pvcStateLabel(trainState)}
          {trainState === "failed" && <span className="font-normal text-red-600 dark:text-red-300">· revisa las muestras</span>}
        </div>
        {!training && (
          <p className="mt-2 text-[12.5px] text-zinc-600 dark:text-white/65">
            Búscala en el catálogo Voz del composer (disco Voice) para narrar con ella en Español u otro idioma.
          </p>
        )}
        {pvcVoiceId && (
          <div className="mt-2 flex items-center gap-2 rounded-xl bg-zinc-100 px-3 py-2 text-[12.5px] text-zinc-800 dark:bg-white/[0.06] dark:text-white/85">
            <span className="min-w-0 flex-1 truncate font-mono">{pvcVoiceId}</span>
            <button type="button" onClick={() => void copyVoiceId()} className="flex shrink-0 items-center gap-1 text-[12px] font-semibold underline-offset-2 hover:underline">
              <Copy className="h-3.5 w-3.5" />Copiar ID
            </button>
          </div>
        )}
        {needsVerification && (
          <div className="mt-2 rounded-xl border border-amber-200/70 bg-amber-50 px-3 py-2 text-[12px] text-amber-800 dark:border-amber-400/25 dark:bg-amber-500/10 dark:text-amber-200">
            ElevenLabs exige verificar tu identidad para esta voz.
            <Button type="button" onClick={() => void requestVerification()} disabled={verifying} className={cn(SECONDARY_BUTTON, "ml-2")}>
              {verifying ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : null}Solicitar verificación
            </Button>
          </div>
        )}
        {error && (
          <p className="mt-2 rounded-xl border border-red-200/70 bg-red-50 px-3 py-2 text-[12px] text-red-700 dark:border-red-400/25 dark:bg-red-500/10 dark:text-red-200">{error}</p>
        )}
      </div>
    )
  }

  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-3">
        <div>
          <AudioLines className="h-4 w-4 text-zinc-900 dark:text-white" />
          <p className="mt-1 text-[13px] font-semibold text-zinc-950 dark:text-white">Cuarto en silencio</p>
          <p className="text-[12px] text-zinc-500 dark:text-white/60">El clon copia el ruido igual que tu voz. Apaga ventiladores y avisos.</p>
        </div>
        <div>
          <Mic className="h-4 w-4 text-zinc-900 dark:text-white" />
          <p className="mt-1 text-[13px] font-semibold text-zinc-950 dark:text-white">Un solo micrófono</p>
          <p className="text-[12px] text-zinc-500 dark:text-white/60">Varias tomas del mismo equipo suman mejor que una sola con ruido.</p>
        </div>
        <div>
          <RefreshCw className="h-4 w-4 text-zinc-900 dark:text-white" />
          <p className="mt-1 text-[13px] font-semibold text-zinc-950 dark:text-white">Distancia fija</p>
          <p className="text-[12px] text-zinc-500 dark:text-white/60">Habla a un palmo y no cambies de sitio entre archivos.</p>
        </div>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label className="text-[12px] text-zinc-700 dark:text-white/75">Nombre</Label>
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="Mi voz profesional…" className={FIELD_CLASS} />
        </div>
        <div className="space-y-1.5">
          <Label className="text-[12px] text-zinc-700 dark:text-white/75">Idioma de la voz</Label>
          <NativeSelect aria-label="Idioma de la voz profesional" value={voiceLanguage} onChange={setVoiceLanguage} options={languageChoices} />
        </div>
      </div>
      <div
        role="button"
        tabIndex={0}
        onClick={() => inputRef.current?.click()}
        onKeyDown={(e) => { if ((e.key === "Enter" || e.key === " ") && !working) inputRef.current?.click() }}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => { e.preventDefault(); void addFiles(e.dataTransfer.files) }}
        className="flex flex-col items-center justify-center gap-1.5 rounded-2xl border border-dashed border-zinc-300 bg-zinc-50/70 px-4 py-6 text-center transition-colors hover:border-zinc-400 hover:bg-zinc-50 dark:border-white/15 dark:bg-white/[0.03] dark:hover:bg-white/[0.05]"
      >
        <Upload className="h-5 w-5 text-zinc-500" />
        <p className="text-[13px] font-medium text-zinc-900 dark:text-white">Haga clic para cargar, o arrastre y suelte</p>
        <p className="text-[11.5px] text-zinc-500 dark:text-white/55">Archivos de audio o vídeo de hasta 25 MB cada uno · máx. {PVC_MAX_FILES}</p>
        <input
          ref={inputRef}
          type="file"
          accept="audio/*,video/*"
          multiple
          className="hidden"
          onChange={(e) => { void addFiles(e.target.files); e.target.value = "" }}
        />
      </div>
      {files.length > 0 && (
        <div className="space-y-1.5">
          {files.map((file, i) => (
            <div key={`${file.name}-${file.size}-${i}`} className="flex items-center gap-2 rounded-xl bg-zinc-100 px-3 py-2 text-[12.5px] text-zinc-800 dark:bg-white/[0.06] dark:text-white/85">
              <AudioLines className="h-4 w-4 shrink-0" />
              <span className="min-w-0 flex-1 truncate">{file.name} · {formatBytes(file.size)}{typeof durations[i] === "number" && durations[i] > 0 ? ` · ${formatClock(durations[i])}` : ""}</span>
              <button type="button" onClick={() => void removeFile(i)} className="shrink-0 text-[12px] font-semibold underline-offset-2 hover:underline">Quitar</button>
            </div>
          ))}
        </div>
      )}
      <div className="rounded-2xl border border-zinc-200 px-3 py-3 dark:border-white/12">
        <p className="text-[12px] font-medium text-zinc-500 dark:text-white/55">Cobertura de la sesión</p>
        <p className="mt-1 text-[28px] font-semibold tabular-nums leading-none tracking-tight text-zinc-950 dark:text-white">
          {formatClock(totalSeconds)}
          <span className="ml-1 text-[14px] font-medium text-zinc-500 dark:text-white/55">/ 30:00</span>
        </p>
        <Progress value={Math.min(100, (totalSeconds / PVC_REQUIRED_SECONDS) * 100)} className="mt-3 h-1.5 bg-zinc-200 dark:bg-white/10 [&>div]:bg-zinc-950 dark:[&>div]:bg-white" />
        <ul className="mt-3 space-y-1 text-[12px] leading-5 text-zinc-600 dark:text-white/70">
          <li>{name.trim() ? "Nombre listo." : "Falta el nombre de la voz."}</li>
          <li>{files.length} {files.length === 1 ? "archivo" : "archivos"} · máximo {PVC_MAX_FILES}, mismo micrófono.</li>
          <li>{meetsMinimum ? "Ya hay 30 minutos. Puedes entrenar." : `Faltan ${formatClock(Math.max(0, PVC_REQUIRED_SECONDS - totalSeconds))} de voz limpia.`}</li>
        </ul>
      </div>
      <div className="flex items-center justify-between gap-3">
        <p className="flex items-center gap-2 text-[12.5px] text-zinc-600 dark:text-white/65">
          <span className={cn("flex h-4 w-4 items-center justify-center rounded-full border", meetsMinimum ? "border-zinc-950 bg-zinc-950 text-white dark:border-white dark:bg-white dark:text-zinc-950" : "border-zinc-300 text-transparent dark:border-white/25")}>
            <Check className="h-3 w-3" />
          </span>
          Se requieren 30 minutos de audio · {formatClock(totalSeconds)} / 30:00
        </p>
        <Button type="button" onClick={() => void startTraining()} disabled={working || !meetsMinimum || !name.trim()} className={PRIMARY_BUTTON}>
          {working ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : null}Siguiente
        </Button>
      </div>
      <p className="text-[11.5px] text-zinc-500 dark:text-white/55">Plan ElevenLabs de pago con 1 espacio profesional libre · entrenamiento ~5 minutos · la voz queda en tu cuenta.</p>
      {error && (
        <p className="rounded-xl border border-red-200/70 bg-red-50 px-3 py-2 text-[12px] text-red-700 dark:border-red-400/25 dark:bg-red-500/10 dark:text-red-200">{error}</p>
      )}
    </div>
  )
}

// ── Voices ────────────────────────────────────────────────────────────────

function CatalogVoiceRows({
  selectedId,
  onSelect,
}: {
  selectedId?: string | null
  onSelect: (id: string, name: string) => void
}) {
  const { voices, loading } = useVoices()
  return (
    <div className="space-y-1" aria-label="Voces del catálogo">
      {loading && <p className="text-xs text-zinc-500">Cargando voces…</p>}
      {voices.map((voice) => (
        <button
          key={voice.voiceId}
          type="button"
          onClick={() => onSelect(voice.voiceId, voice.name)}
          aria-pressed={selectedId === voice.voiceId}
          className="flex min-h-11 w-full items-center gap-2 rounded-xl px-2 py-1.5 text-left hover:bg-zinc-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-400 dark:hover:bg-white/10"
        >
          <Mic className="h-4 w-4 shrink-0" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px] font-medium leading-tight">{voice.name}</span>
            <span className="block truncate text-[12px] leading-tight text-zinc-500">
              {voice.description || voice.labels?.accent || voice.category}
            </span>
          </span>
          {selectedId === voice.voiceId && <Check className="h-3.5 w-3.5 shrink-0" />}
        </button>
      ))}
    </div>
  )
}

function VoicesPanel({
  status,
  voices,
  loading,
  selectedVoiceId,
  onSelectVoice,
  language,
  languageOptions,
  onVoicesChange,
  onClose,
  onOpenTab,
  catalogVoiceId,
  onSelectCatalogVoice,
}: {
  status: VoiceStudioStatus | null
  voices: VoiceStudioVoice[]
  loading: boolean
  selectedVoiceId: string | null
  onSelectVoice: (voice: { id: string; name: string } | null) => void
  language: string
  languageOptions: readonly string[]
  onVoicesChange: () => Promise<void>
  onClose: () => void
  onOpenTab: (tab: VoiceStudioTab) => void
  catalogVoiceId?: string | null
  onSelectCatalogVoice?: (id: string, name: string) => void
}) {
  const [consent, setConsent] = React.useState(false)
  const { play, stop, playingKey } = useBlobAudio()
  const [name, setName] = React.useState("")
  const [voiceLanguage, setVoiceLanguage] = React.useState(language || "Spanish")
  const [refText, setRefText] = React.useState("")
  const [sample, setSample] = React.useState<{
    blob: Blob
    filename: string
    source: "record" | "upload"
    duration: number
  } | null>(null)
  const [recording, setRecording] = React.useState(false)
  const [elapsed, setElapsed] = React.useState(0)
  const [creating, setCreating] = React.useState(false)
  const [cloneMode, setCloneMode] = React.useState<"instant" | "pro" | null>(null)
  const [deleting, setDeleting] = React.useState<string | null>(null)
  const [testText, setTestText] = React.useState("Hola, soy tu nueva voz en SiraGPT. ¿Qué creamos hoy?")
  const [testing, setTesting] = React.useState(false)
  const captureRef = React.useRef<{
    recorder: MediaRecorder
    startedAt: number
    stoppedAt?: number
    limit?: number
  } | null>(null)
  const streamRef = React.useRef<MediaStream | null>(null)
  const fileInputRef = React.useRef<HTMLInputElement | null>(null)

  const [details, setDetails] = React.useState(false)
  const [checking, setChecking] = React.useState(false)
  const [requestingMic, setRequestingMic] = React.useState(false)
  const closeButtonRef = React.useRef<HTMLButtonElement>(null)
  React.useEffect(() => {
    if (cloneMode) closeButtonRef.current?.focus()
  }, [cloneMode])
  const [sampleError, setSampleError] = React.useState("")
  const [lab, setLab] = React.useState<SampleLab | null>(null)
  const [testSpeed, setTestSpeed] = React.useState(1)
  const [level, setLevel] = React.useState(0)
  const selectionRef = React.useRef(0)
  const rafRef = React.useRef<number | null>(null)
  const meterCtxRef = React.useRef<AudioContext | null>(null)
  const meterGenRef = React.useRef(0)
  const stopMeter = React.useCallback(() => {
    meterGenRef.current += 1
    if (rafRef.current != null) {
      window.cancelAnimationFrame(rafRef.current)
      rafRef.current = null
    }
    const ctx = meterCtxRef.current
    meterCtxRef.current = null
    if (ctx && ctx.state !== "closed") void ctx.close().catch(() => {})
    setLevel(0)
  }, [])
  const aliveRef = React.useRef(true)
  React.useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
      selectionRef.current += 1
    }
  }, [])
  const acceptSample = async (file: File) => {
    const selection = ++selectionRef.current
    setSample(null)
    setLab(null)
    setDetails(false)
    setConsent(false)
    setSampleError("")
    setChecking(false)
    if (file.size > 10 * MB) {
      setSampleError("La muestra supera los 10 MB")
      return
    }
    if (
      !/^(audio|video)\//.test(file.type) &&
      !/\.(wav|mp3|m4a|ogg|opus|flac|webm|mp4|mov)$/i.test(file.name)
    ) {
      setSampleError("Elige un archivo de audio o video")
      return
    }
    setChecking(true)
    const duration = await loadAudioDurationSeconds(file)
    if (selection !== selectionRef.current || !aliveRef.current) return
    let report: SampleLab | null = null
    if (duration >= 10 && duration <= MAX_RECORD_SECONDS + 0.5) {
      report = await analyzeAudioBlob(file)
      if (selection !== selectionRef.current || !aliveRef.current) return
    }
    setChecking(false)
    if (!duration) {
      setSampleError("No se pudo leer el audio. Prueba con un archivo WAV o MP3.")
      return
    }
    setLab(report)
    setSample({ blob: file, filename: file.name, source: "upload", duration })
    if (duration < 10) setSampleError("Se requieren al menos 10 segundos de audio")
    else if (duration > MAX_RECORD_SECONDS + 0.5)
      setSampleError("La muestra debe durar entre 10 y 20 segundos")
  }
  const stopRecording = React.useCallback(() => {
    stopMeter()
    const capture = captureRef.current
    captureRef.current = null
    if (capture) {
      if (capture.limit != null) window.clearTimeout(capture.limit)
      capture.stoppedAt = performance.now()
      if (capture.recorder.state !== "inactive") capture.recorder.stop()
    }
    streamRef.current?.getTracks().forEach((t) => t.stop())
    streamRef.current = null
    setRecording(false)
  }, [stopMeter])

  React.useEffect(() => () => stopRecording(), [stopRecording])

  React.useEffect(() => {
    const capture = captureRef.current
    if (!recording || !capture) return
    let frame = 0
    const tick = () => {
      if (captureRef.current !== capture) return
      const seconds = Math.floor((performance.now() - capture.startedAt) / 1000)
      setElapsed((current) => (current === seconds ? current : seconds))
      if (seconds >= MAX_RECORD_SECONDS) {
        stopRecording()
        return
      }
      frame = window.requestAnimationFrame(tick)
    }
    frame = window.requestAnimationFrame(tick)
    return () => window.cancelAnimationFrame(frame)
  }, [recording, stopRecording])

  const startMeter = (stream: MediaStream) => {
    stopMeter()
    const generation = meterGenRef.current
    try {
      const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      if (!Ctor) return
      const ctx = new Ctor()
      if (generation !== meterGenRef.current) {
        void ctx.close().catch(() => {})
        return
      }
      meterCtxRef.current = ctx
      void ctx.resume().catch(() => {})
      const source = ctx.createMediaStreamSource(stream)
      const analyser = ctx.createAnalyser()
      analyser.fftSize = 1024
      source.connect(analyser)
      const data = new Uint8Array(analyser.fftSize)
      let last = 0
      const tick = (now: number) => {
        if (generation !== meterGenRef.current) return
        try {
          analyser.getByteTimeDomainData(data)
          if (now - last > 80) {
            last = now
            let sum = 0
            for (let i = 0; i < data.length; i++) {
              const sample = (data[i] - 128) / 128
              sum += sample * sample
            }
            const next = Math.min(1, Math.sqrt(sum / data.length) * 3.2)
            setLevel((prev) => prev * 0.55 + next * 0.45)
          }
          rafRef.current = window.requestAnimationFrame(tick)
        } catch {
          /* The take continues if the meter stops. */
        }
      }
      rafRef.current = window.requestAnimationFrame(tick)
    } catch {
      /* Recording still works when the meter cannot start. */
    }
  }

  const startRecording = async () => {
    const requestId = ++selectionRef.current
    const current = () => aliveRef.current && requestId === selectionRef.current
    stop()
    setRequestingMic(true)
    try {
      if (typeof MediaRecorder === "undefined" || !navigator.mediaDevices?.getUserMedia) {
        toast.error("Tu navegador no permite grabar. Sube un archivo de audio.")
        return
      }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      if (!current()) {
        stream.getTracks().forEach((t) => t.stop())
        return
      }
      streamRef.current = stream
      startMeter(stream)
      const mime = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg"].find((m) =>
        MediaRecorder.isTypeSupported(m),
      )
      const recorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream)
      // Recording events can arrive after close, a new take, or a file
      // selection. Never share chunks or permission callbacks between them.
      const chunks: Blob[] = []
      const capture: NonNullable<typeof captureRef.current> = { recorder, startedAt: performance.now() }
      captureRef.current = capture
      recorder.ondataavailable = (e) => {
        if (current() && e.data.size > 0) chunks.push(e.data)
      }
      recorder.onstop = () => {
        if (captureRef.current === capture) stopRecording()
        if (!current() || !chunks.length) return
        const type = recorder.mimeType || "audio/webm"
        const blob = new Blob(chunks, { type })
        const ext = /mp4/.test(type) ? "m4a" : /ogg/.test(type) ? "ogg" : "webm"
        const duration = ((capture.stoppedAt ?? performance.now()) - capture.startedAt) / 1000
        setSample({ blob, filename: `grabacion.${ext}`, source: "record", duration })
        setLab(null)
        if (duration < 10) setSampleError("Se requieren al menos 10 segundos de audio")
        else if (duration > MAX_RECORD_SECONDS + 0.5) setSampleError("La muestra debe durar entre 10 y 20 segundos")
        else {
          void analyzeAudioBlob(blob).then((report) => {
            if (current()) setLab(report)
          })
        }
      }
      setSample(null)
      setLab(null)
      setSampleError("")
      setDetails(false)
      setConsent(false)
      setChecking(false)
      recorder.start(250)
      // The visual counter may pause in a background tab.
      capture.limit = window.setTimeout(() => {
        if (captureRef.current === capture) stopRecording()
      }, MAX_RECORD_SECONDS * 1000)
      setElapsed(0)
      setRecording(true)
    } catch (err) {
      if (!current()) return
      toast.error(errorMessage(err, "No se pudo acceder al micrófono"))
      stopRecording()
    } finally {
      if (current()) setRequestingMic(false)
    }
  }

  const createVoice = async () => {
    if (!name.trim()) {
      toast.error("Ponle un nombre a la voz")
      return
    }
    if (!sample || sample.duration < 10 || sample.duration > MAX_RECORD_SECONDS + 0.5 || !consent) return
    setCreating(true)
    try {
      const res = await apiClient.cloneVoiceStudioVoice({
        audio: sample.blob,
        filename: sample.filename,
        name: name.trim(),
        language: voiceLanguage,
        refText: refText.trim() || undefined,
      })
      toast.success(`Voz «${res.voice.name}» creada`)
      setName("")
      setRefText("")
      setSample(null)
      setLab(null)
      setDetails(false)
      setCloneMode(null)
      await onVoicesChange()
      onSelectVoice({ id: res.voice.id, name: res.voice.name })
    } catch (err) {
      toast.error(errorMessage(err, "No se pudo crear la voz"))
    } finally {
      setCreating(false)
    }
  }

  const deleteVoice = async (voice: VoiceStudioVoice) => {
    if (!window.confirm(`¿Eliminar la voz «${voice.name}»?`)) return
    setDeleting(voice.id)
    try {
      await apiClient.deleteVoiceStudioVoice(voice.id)
      if (selectedVoiceId === voice.id) onSelectVoice(null)
      await onVoicesChange()
      toast.success("Voz eliminada")
    } catch (err) {
      toast.error(errorMessage(err, "No se pudo eliminar la voz"))
    } finally {
      setDeleting(null)
    }
  }

  const previewVoice = async (voice: VoiceStudioVoice) => {
    if (playingKey === `voice:${voice.id}`) {
      stop()
      return
    }
    try {
      const blob = await apiClient.fetchVoiceStudioVoicePreview(voice.id)
      play(`voice:${voice.id}`, blob)
    } catch (err) {
      toast.error(errorMessage(err, "No se pudo reproducir la muestra"))
    }
  }

  const testVoice = async () => {
    if (!testText.trim()) return
    if (playingKey === "test") {
      stop()
      return
    }
    setTesting(true)
    try {
      const blob = await apiClient.previewVoiceStudioSpeech({
        text: testText.trim().slice(0, 600),
        voiceId: selectedVoiceId || null,
        language: voiceLanguage,
        speed: testSpeed,
      })
      play("test", blob)
    } catch (err) {
      toast.error(errorMessage(err, "No se pudo generar la prueba"))
    } finally {
      setTesting(false)
    }
  }

  const languageChoices = languageOptions.map((l) => ({ value: l, label: languageLabel(l) }))
  const validSample = Boolean(
    sample &&
      sample.duration >= 10 &&
      sample.duration <= MAX_RECORD_SECONDS + 0.5 &&
      sample.blob.size <= 10 * MB,
  )
  const closeFlow = () => {
    if (creating) return
    selectionRef.current += 1
    setChecking(false)
    setRequestingMic(false)
    stopRecording()
    stop()
    setCloneMode(null)
    setDetails(false)
  }
  const cardClass =
    "w-full rounded-2xl border border-zinc-200 bg-white p-3 text-left transition-colors hover:border-zinc-400 hover:bg-zinc-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-400 dark:border-white/15 dark:bg-zinc-950 dark:hover:bg-white/5"
  const voiceCap = status?.limits?.maxVoices || 0
  const defaultVoiceOn = !selectedVoiceId && !(onSelectCatalogVoice && catalogVoiceId)
  return (
    <>
      <aside
        data-testid="voice-create-panel"
        aria-label="Crear voz"
        className={cn(
          "absolute bottom-0 right-0 top-14 z-20 w-full overflow-y-auto border-l border-zinc-200/80 bg-background px-4 pb-6 pt-3 text-foreground dark:border-white/10",
          VOICE_RAIL,
          cloneMode && "hidden md:block",
        )}
      >
        <div className="mb-4 flex items-start gap-2">
          <span className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-xl bg-zinc-950 text-white dark:bg-white dark:text-zinc-950">
            <AudioLines className="h-4 w-4" />
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="text-[15px] font-semibold leading-tight">Crear voz</h2>
            <p className="mt-0.5 text-[12px] tabular-nums text-zinc-500">
              {voices.length}
              {voiceCap ? ` / ${voiceCap}` : ""} creadas
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar panel de voz"
            className="grid h-11 w-11 shrink-0 place-items-center rounded-full hover:bg-zinc-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-400 dark:hover:bg-white/10"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        {voiceCap > 0 && (
          <div
            className="mb-4 h-1 overflow-hidden rounded-full bg-zinc-200 dark:bg-white/10"
            role="meter"
            aria-label="Voces creadas"
            aria-valuemin={0}
            aria-valuemax={voiceCap}
            aria-valuenow={voices.length}
          >
            <div className="h-full bg-zinc-950 dark:bg-white" style={{ width: `${Math.min(100, (voices.length / voiceCap) * 100)}%` }} />
          </div>
        )}
        <p className="mb-2 text-[12px] font-medium text-zinc-500">Nuevo clon</p>
        <div className="space-y-2">
          <button
            type="button"
            onClick={() => {
              selectionRef.current += 1
              setChecking(false)
              setRequestingMic(false)
              stopRecording()
              setCloneMode("instant")
              setDetails(false)
            }}
            data-testid="voice-clone-instant"
            aria-pressed={cloneMode === "instant"}
            className={cn(cardClass, cloneMode === "instant" && "border-zinc-950 dark:border-white")}
          >
            <span className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-2 text-[13px] font-semibold leading-tight">
                <AudioLines className="h-4 w-4 shrink-0" />
                Clon de voz instantánea
              </span>
              <span className="shrink-0 rounded-full border border-zinc-200 px-2 py-0.5 text-[11px] font-medium text-zinc-600 dark:border-white/15 dark:text-white/70">10–20 s</span>
            </span>
            <span className="mt-2 block text-[12px] leading-5 text-zinc-600 dark:text-white/70">
              Clona tu voz con solo 10 segundos de audio.
            </span>
            <span className="mt-2 block text-[12px] text-zinc-500">2 minutos · Sira Voz</span>
          </button>
          <button
            type="button"
            onClick={() => {
              selectionRef.current += 1
              setChecking(false)
              setRequestingMic(false)
              stopRecording()
              stop()
              setCloneMode("pro")
            }}
            data-testid="voice-clone-professional"
            aria-pressed={cloneMode === "pro"}
            className={cn(cardClass, cloneMode === "pro" && "border-zinc-950 dark:border-white")}
          >
            <span className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-2 text-[13px] font-semibold leading-tight">
                <Mic className="h-4 w-4 shrink-0" />
                Clon de voz profesional
              </span>
              <span className="shrink-0 rounded-full border border-zinc-200 px-2 py-0.5 text-[11px] font-medium text-zinc-600 dark:border-white/15 dark:text-white/70">30 min</span>
            </span>
            <span className="mt-2 block text-[12px] leading-5 text-zinc-600 dark:text-white/70">
              Crea la réplica digital más realista de tu voz. Requiere al menos 30 minutos de audio limpio.
            </span>
            <span className="mt-2 block text-[12px] text-zinc-500">5 minutos · según tu plan</span>
          </button>
        </div>
        <div className="mt-5" aria-label="Mis voces">
          <p className="mb-2 text-[12px] font-medium text-zinc-500">Biblioteca</p>
          {loading && <p className="text-[12px] text-zinc-500">Cargando tus voces…</p>}
          {!loading && voices.length === 0 && (
            <p className="mb-2 text-[12px] leading-5 text-zinc-500">Aún no tienes clones. Los que crees se quedan aquí.</p>
          )}
          <div className="space-y-1">
            {voices.map((voice) => {
              const created = formatVoiceDate(voice.createdAt)
              return (
                <div
                  key={voice.id}
                  className={cn(
                    "flex items-center gap-1 rounded-xl px-1 py-1",
                    selectedVoiceId === voice.id ? "bg-zinc-100 dark:bg-white/10" : "hover:bg-zinc-50 dark:hover:bg-white/5",
                  )}
                >
                  <button
                    type="button"
                    onClick={() => void previewVoice(voice)}
                    aria-label={`Escuchar la muestra de ${voice.name}`}
                    className="grid h-11 w-11 shrink-0 place-items-center rounded-full hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-400 dark:hover:bg-zinc-900"
                  >
                    {playingKey === `voice:${voice.id}` ? (
                      <Pause className="h-4 w-4" />
                    ) : (
                      <Play className="h-4 w-4" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => onSelectVoice({ id: voice.id, name: voice.name })}
                    aria-pressed={selectedVoiceId === voice.id}
                    className="min-w-0 flex-1 py-1 text-left"
                  >
                    <span className="block truncate text-[13px] font-medium leading-tight">{voice.name}</span>
                    <span className="block truncate text-[12px] text-zinc-500">
                      {languageLabel(voice.language)} · Sira Voz{created ? ` · ${created}` : ""}
                    </span>
                  </button>
                  {selectedVoiceId === voice.id && <Check className="h-4 w-4 shrink-0" />}
                  <button
                    type="button"
                    disabled={deleting === voice.id}
                    onClick={() => void deleteVoice(voice)}
                    aria-label={`Eliminar la voz ${voice.name}`}
                    className="grid h-11 w-11 shrink-0 place-items-center rounded-full text-zinc-500 hover:bg-white hover:text-zinc-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-400 disabled:opacity-40 dark:hover:bg-zinc-900 dark:hover:text-white"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              )
            })}
            {onSelectCatalogVoice && (
              <CatalogVoiceRows selectedId={catalogVoiceId} onSelect={onSelectCatalogVoice} />
            )}
            <button
              type="button"
              onClick={() => onSelectVoice(null)}
              aria-pressed={defaultVoiceOn}
              className={cn(
                "flex min-h-11 w-full items-center gap-2 rounded-xl px-2 py-2 text-left text-[13px]",
                defaultVoiceOn ? "bg-zinc-100 dark:bg-white/10" : "hover:bg-zinc-50 dark:hover:bg-white/5",
              )}
            >
              <Mic className="h-4 w-4 shrink-0" />
              <span className="min-w-0 flex-1">
                <span className="block font-medium leading-tight">Voz predeterminada de Sira</span>
                <span className="block text-[12px] text-zinc-500">Lista para narrar, sin clonar</span>
              </span>
              {defaultVoiceOn && <Check className="h-4 w-4 shrink-0" />}
            </button>
          </div>
        </div>
        <details className="group mt-5 border-t border-zinc-200 pt-4 text-foreground dark:border-white/10">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-2 rounded-lg py-1 text-[13px] font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-400 [&::-webkit-details-marker]:hidden">
            Más herramientas de voz
            <ChevronDown className="h-4 w-4 text-zinc-500 transition-transform duration-200 group-open:rotate-180 motion-reduce:transition-none" />
          </summary>
          <div className="mt-3 grid grid-cols-2 gap-2">
            {TABS.filter((t) => t.id !== "voices").map((t) => {
              const Icon = t.icon
              return (
                <button
                  type="button"
                  key={t.id}
                  aria-label={t.label}
                  onClick={() => onOpenTab(t.id)}
                  className="rounded-xl border border-zinc-200 px-2.5 py-2 text-left hover:bg-zinc-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-400 dark:border-white/12 dark:hover:bg-white/5"
                >
                  <Icon className="h-4 w-4" />
                  <span className="mt-1 block text-[12px] font-semibold">{t.label}</span>
                  <span className="block text-[11px] leading-4 text-zinc-500">{t.hint}</span>
                </button>
              )
            })}
          </div>
          <div className="mt-3 rounded-2xl border border-zinc-200 p-3 dark:border-white/12">
            <p className="text-[13px] font-semibold">Banco de prueba</p>
            <p className="mt-0.5 text-[12px] leading-5 text-zinc-500">Escucha la voz elegida antes de usarla en el compositor.</p>
            <Input
              aria-label="Texto para probar Sira Voz"
              value={testText}
              onChange={(e) => setTestText(e.target.value)}
              maxLength={600}
              className="my-2 h-10 text-[13px]"
            />
            <div className="mb-2 flex gap-1" role="group" aria-label="Velocidad de la prueba">
              {TEST_SPEEDS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  aria-pressed={testSpeed === preset.speed}
                  onClick={() => setTestSpeed(preset.speed)}
                  className={cn(
                    "h-9 flex-1 rounded-full border text-[12px] font-medium",
                    testSpeed === preset.speed
                      ? "border-zinc-950 bg-zinc-950 text-white dark:border-white dark:bg-white dark:text-zinc-950"
                      : "border-zinc-200 text-zinc-700 hover:bg-zinc-50 dark:border-white/15 dark:text-white/80 dark:hover:bg-white/5",
                  )}
                >
                  {preset.label}
                </button>
              ))}
            </div>
            <label className="mb-3 block text-[12px] text-zinc-600 dark:text-white/70">
              <span className="flex items-center justify-between">
                Velocidad
                <span className="tabular-nums">{testSpeed.toFixed(2)}×</span>
              </span>
              <input
                type="range"
                min={0.5}
                max={2}
                step={0.05}
                value={testSpeed}
                aria-label="Velocidad de la prueba"
                onChange={(e) => setTestSpeed(Number(e.target.value))}
                className="mt-1 w-full accent-zinc-950"
              />
            </label>
            <button
              type="button"
              disabled={testing || !status?.ok}
              onClick={() => void testVoice()}
              className="inline-flex h-10 items-center rounded-full bg-zinc-950 px-4 text-[13px] font-semibold text-white disabled:opacity-50 dark:bg-white dark:text-zinc-950"
            >
              {testing ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
              {playingKey === "test" ? "Detener" : "Probar voz de Sira"}
            </button>
          </div>
        </details>
      </aside>
      {cloneMode && (
        <section
          data-testid="voice-clone-workspace"
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation()
              closeFlow()
            }
          }}
          aria-label={cloneMode === "instant" ? "Clon de voz instantánea" : "Clon de voz profesional"}
          className="absolute inset-x-0 bottom-0 top-14 z-20 overflow-y-auto bg-background md:right-[320px]"
        >
          <div className="flex min-h-full items-center justify-center px-5 py-14 md:px-8">
            <div className="relative w-full max-w-[556px] md:-translate-y-3">
              <button
                type="button"
                ref={closeButtonRef}
                disabled={creating}
                onClick={closeFlow}
                aria-label="Cerrar creación de voz"
                className="absolute -right-2 -top-10 grid h-9 w-9 place-items-center text-zinc-600 hover:text-zinc-950 dark:text-zinc-300"
              >
                <X className="h-7 w-7" strokeWidth={1} />
              </button>
              {cloneMode === "pro" ? (
                <ProfessionalVoicePanel language={language} languageOptions={languageOptions} />
              ) : (
                <>
                  {!details ? (
                    <>
                      <ol className="mb-4 flex items-center gap-2 text-[12px] text-zinc-500" aria-label="Pasos del clon instantáneo">
                        <li className="font-semibold text-zinc-950 dark:text-white">1 · Muestra</li>
                        <li aria-hidden className="h-px w-6 bg-zinc-300 dark:bg-white/20" />
                        <li>2 · Identidad</li>
                      </ol>
                      <div className="mb-5 grid gap-4 sm:grid-cols-3" data-testid="voice-recording-tips">
                        {[
                          {
                            Icon: VolumeX,
                            title: "Cuarto en silencio",
                            text: "El clon copia el ruido igual que tu voz. Apaga ventiladores y avisos.",
                          },
                          {
                            Icon: ThumbsUp,
                            title: "Un solo micrófono",
                            text: "El de los auriculares basta. No cambies de equipo a media toma.",
                          },
                          {
                            Icon: Mic,
                            title: "Distancia fija",
                            text: "Habla a un palmo, sin girar la cabeza ni taparte la boca.",
                          },
                        ].map(({ Icon, title, text }) => (
                          <div key={title}>
                            <Icon className="mb-2 h-4 w-4" />
                            <p className="text-[13px] font-medium leading-snug">{title}</p>
                            <p className="mt-1 text-[12px] leading-[1.45] text-zinc-500 dark:text-zinc-400">
                              {text}
                            </p>
                          </div>
                        ))}
                      </div>
                      <div className="mb-4 rounded-2xl border border-zinc-200 bg-zinc-50/80 px-4 py-3 dark:border-white/12 dark:bg-white/[0.03]">
                        <div className="flex items-start justify-between gap-3">
                          <p className="text-[13px] font-semibold text-zinc-950 dark:text-white">Guion de unos 15 segundos</p>
                          <button
                            type="button"
                            onClick={() => void copyTextSafe(CLONE_SCRIPT).then((result) => {
                              if (result?.ok) toast.success("Guion copiado")
                              else toast.error("No se pudo copiar el guion")
                            })}
                            className="shrink-0 text-[12px] font-semibold underline-offset-2 hover:underline"
                          >
                            Copiar guion
                          </button>
                        </div>
                        <p className="mt-1 text-[13px] leading-6 text-zinc-700 dark:text-white/80">{CLONE_SCRIPT}</p>
                      </div>
                      <div
                        data-testid="voice-sample-dropzone"
                        onDragOver={(e) => e.preventDefault()}
                        onDrop={(e) => {
                          e.preventDefault()
                          if (!recording && !requestingMic && !checking && e.dataTransfer.files[0])
                            void acceptSample(e.dataTransfer.files[0])
                        }}
                        className="flex min-h-[208px] flex-col items-center justify-center rounded-xl border border-dotted border-zinc-400/70 bg-zinc-50/50 px-4 py-6 text-center dark:bg-white/[0.02]"
                      >
                        <button
                          type="button"
                          disabled={recording || requestingMic || checking}
                          onClick={() => fileInputRef.current?.click()}
                          className="flex flex-col items-center gap-2 disabled:opacity-50"
                        >
                          <span className="mb-1 grid h-9 w-9 place-items-center rounded-lg border border-zinc-200 bg-background">
                            <FilePlus2 className="h-4 w-4" />
                          </span>
                          <span className="text-[13px] font-medium">
                            Haga clic para cargar, o arrastre y suelte
                          </span>
                          <span className="text-[12px] text-zinc-500">
                            Archivos de audio o video de hasta 10 MB cada uno
                          </span>
                        </button>
                        <input
                          data-testid="voice-sample-input"
                          ref={fileInputRef}
                          type="file"
                          accept="audio/*,video/*"
                          className="hidden"
                          onChange={(e) => {
                            const file = e.target.files?.[0]
                            e.target.value = ""
                            if (file) void acceptSample(file)
                          }}
                        />
                        <span className="my-2 text-xs text-zinc-500">o</span>
                        <button
                          type="button"
                          title="Grabar con el micrófono"
                          disabled={checking || requestingMic}
                          onClick={() => (recording ? stopRecording() : void startRecording())}
                          className="flex items-center gap-2 rounded-lg border border-zinc-200 bg-background px-3 py-1.5 text-[12px] shadow-sm dark:border-white/15"
                        >
                          {recording ? <Square className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
                          {recording
                            ? `Grabando… ${elapsed}s / ${MAX_RECORD_SECONDS}s · Detener`
                            : requestingMic
                              ? "Conectando micrófono…"
                              : "Grabar audio"}
                        </button>
                        {recording && (
                          <div className="mt-3 w-full max-w-xs text-left">
                            <div className="mb-1 flex justify-between text-[12px] tabular-nums text-zinc-600 dark:text-white/70">
                              <span>Toma</span>
                              <span>{elapsed < 10 ? `Faltan ${10 - elapsed} s` : "Duración válida"}</span>
                            </div>
                            <div className="h-1.5 overflow-hidden rounded-full bg-zinc-200 dark:bg-white/15" aria-hidden="true">
                              <div
                                className="h-full bg-zinc-950 motion-reduce:transition-none dark:bg-white"
                                style={{ width: `${Math.min(100, (elapsed / MAX_RECORD_SECONDS) * 100)}%` }}
                              />
                            </div>
                            <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-zinc-200 dark:bg-white/15" aria-hidden="true">
                              <div
                                className="h-full origin-left bg-zinc-950 dark:bg-white"
                                style={{ transform: `scaleX(${Math.max(0.04, level)})` }}
                              />
                            </div>
                            <p className="mt-1 text-[11px] text-zinc-500">Nivel del micrófono</p>
                          </div>
                        )}
                      </div>
                      {checking && (
                        <p role="status" className="mt-2 text-xs text-zinc-500">
                          Comprobando el audio…
                        </p>
                      )}
                      {sample && (
                        <div className="mt-3 flex items-center gap-2 text-xs">
                          <AudioLines className="h-4 w-4 shrink-0" />
                          <span className="min-w-0 flex-1 truncate">
                            {sample.filename} · {formatClock(sample.duration)} ·{" "}
                            {formatBytes(sample.blob.size)}
                          </span>
                          <button
                            type="button"
                            disabled={requestingMic}
                            onClick={() => (playingKey === "sample" ? stop() : play("sample", sample.blob))}
                          >
                            {playingKey === "sample" ? "Detener" : "Escuchar"}
                          </button>
                          <button
                            type="button"
                            disabled={recording || requestingMic}
                            onClick={() => {
                              selectionRef.current += 1
                              stop()
                              setSample(null)
                              setLab(null)
                              setSampleError("")
                            }}
                          >
                            Quitar
                          </button>
                        </div>
                      )}
                      {sampleError && (
                        <p role="alert" className="mt-2 text-xs text-red-600">
                          {sampleError}
                        </p>
                      )}
                      {lab && !sampleError && <SampleLabCard lab={lab} />}
                      <div className="mt-3 flex items-center justify-between gap-3">
                        <p className="flex items-center gap-2 text-[12px]">
                          {validSample ? (
                            <Check className="h-4 w-4" />
                          ) : (
                            <Circle className="h-4 w-4 text-zinc-200" />
                          )}
                          Se requieren 10 segundos de audio
                        </p>
                        <Button
                          type="button"
                          disabled={!validSample || recording || requestingMic || checking}
                          onClick={() => setDetails(true)}
                          className={cn(PRIMARY_BUTTON, "rounded-lg")}
                        >
                          Siguiente
                        </Button>
                      </div>
                    </>
                  ) : (
                    <div className="space-y-4" data-testid="voice-clone-details">
                      <ol className="flex items-center gap-2 text-[12px] text-zinc-500" aria-label="Pasos del clon instantáneo">
                        <li>1 · Muestra</li>
                        <li aria-hidden className="h-px w-6 bg-zinc-300 dark:bg-white/20" />
                        <li className="font-semibold text-zinc-950 dark:text-white">2 · Identidad</li>
                      </ol>
                      <h2 className="text-lg font-semibold">Clonar una voz nueva</h2>
                      <p className="text-sm text-zinc-500">
                        Tu muestra está lista. Esta voz estará disponible con Sira Voz.
                      </p>
                      {sample && (
                        <p className="text-[12px] text-zinc-600 dark:text-white/70">
                          {sample.filename} · {formatClock(sample.duration)}
                          {lab ? ` · calidad ${lab.score}/100` : ""}
                        </p>
                      )}
                      {lab && <SampleLabCard lab={lab} />}
                      <div className="space-y-1">
                        <Label htmlFor="clone-voice-name">Nombre</Label>
                        <Input
                          id="clone-voice-name"
                          value={name}
                          onChange={(e) => setName(e.target.value)}
                          maxLength={80}
                          placeholder="Mi voz"
                        />
                      </div>
                      <div className="space-y-1">
                        <Label>Idioma de la muestra</Label>
                        <NativeSelect
                          aria-label="Idioma de la muestra"
                          value={voiceLanguage}
                          onChange={setVoiceLanguage}
                          options={languageChoices}
                        />
                      </div>
                      <div className="space-y-1">
                        <Label htmlFor="clone-voice-text">Texto de la muestra (opcional)</Label>
                        <Textarea
                          id="clone-voice-text"
                          value={refText}
                          onChange={(e) => setRefText(e.target.value)}
                          maxLength={1000}
                          placeholder="Escribe exactamente lo que dice la grabación"
                        />
                      </div>
                      <label className="flex items-start gap-2 text-xs">
                        <input
                          type="checkbox"
                          checked={consent}
                          onChange={(e) => setConsent(e.target.checked)}
                          className="mt-0.5"
                        />
                        Confirmo que esta es mi voz o que tengo autorización para usarla.
                      </label>
                      {!status?.ok && (
                        <p role="status" className="text-xs text-zinc-500">
                          {status
                            ? "El servicio de clonación no está disponible. Intenta de nuevo más tarde."
                            : "Conectando con el servicio de voz…"}
                        </p>
                      )}
                      <div className="flex justify-between">
                        <Button
                          type="button"
                          variant="ghost"
                          disabled={creating}
                          onClick={() => setDetails(false)}
                        >
                          Atrás
                        </Button>
                        <Button
                          type="button"
                          onClick={() => void createVoice()}
                          disabled={creating || !name.trim() || !consent || !status?.ok}
                          className={PRIMARY_BUTTON}
                        >
                          {creating && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Crear voz
                        </Button>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </section>
      )}
    </>
  )
}

// ── Job progress card (shared by Dub / Audiobook / Jobs) ───────────────────

function JobCard({ job, onCancel, onOpenChat, compact }: { job: VoiceStudioJob; onCancel?: (job: VoiceStudioJob) => void; onOpenChat?: (job: VoiceStudioJob) => void; compact?: boolean }) {
  const [downloading, setDownloading] = React.useState<"file" | "srt" | null>(null)
  const active = isActiveJob(job)
  const result = job.result || null
  const download = async (kind: "file" | "srt") => {
    setDownloading(kind)
    try {
      if (kind === "srt") {
        const blob = await apiClient.downloadVoiceStudioSubtitles(job.id)
        triggerDownload(blob, `${(result?.filename || "doblaje").replace(/\.[a-z0-9]+$/i, "")}.srt`)
      } else {
        const blob = await apiClient.downloadVoiceStudioJob(job.id)
        const name = job.kind === "audiobook"
          ? `${(result?.title || "audiolibro").replace(/[\\/:*?"<>|]+/g, " ").trim()}.${result?.format || "m4b"}`
          : result?.filename || "resultado"
        triggerDownload(blob, name)
      }
    } catch (err) {
      toast.error(errorMessage(err, "No se pudo descargar"))
    } finally {
      setDownloading(null)
    }
  }
  const Icon = job.kind === "audiobook" ? BookAudio : Clapperboard
  const mediaUrl = resolveMediaUrl(result?.downloadUrl)
  const isVideo = String(result?.mime || "").startsWith("video/")
  return (
    <div className={cn(CARD_CLASS, "space-y-3")}>
      <div className="flex items-start gap-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-zinc-100 text-zinc-900 dark:bg-white/10 dark:text-white"><Icon className="h-4 w-4" /></span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13px] font-semibold text-zinc-950 dark:text-white">{job.title || (job.kind === "audiobook" ? "Audiolibro" : "Doblaje")}</p>
          <p className={cn("text-[12px]", job.status === "failed" ? "text-red-600 dark:text-red-300" : "text-zinc-500 dark:text-white/60")}>
            {jobStatusLabel(job)}{active ? ` · ${job.progress}%` : ""}
          </p>
        </div>
        {active && onCancel && (
          <Button type="button" variant="ghost" size="sm" onClick={() => onCancel(job)} className={SECONDARY_BUTTON}>Cancelar</Button>
        )}
      </div>
      {active && <Progress value={job.progress} className="h-1.5 bg-zinc-200 dark:bg-white/10 [&>div]:bg-zinc-950 dark:[&>div]:bg-white" />}
      {job.status === "failed" && job.error && (
        <p className="rounded-xl border border-red-200/70 bg-red-50 px-3 py-2 text-[12px] text-red-700 dark:border-red-400/25 dark:bg-red-500/10 dark:text-red-200">{job.error}</p>
      )}
      {job.status === "done" && result && (
        <div className="space-y-2">
          {!compact && mediaUrl && (
            isVideo
              ? <video controls preload="metadata" src={mediaUrl} className="w-full rounded-xl bg-black" />
              : <audio controls preload="metadata" src={mediaUrl} className="w-full" />
          )}
          <p className="text-[12px] text-zinc-600 dark:text-white/65">
            {result.kind === "audiobook"
              ? `${result.chapters || 0} capítulo${result.chapters === 1 ? "" : "s"}${result.durationSeconds ? ` · ${formatClock(result.durationSeconds)}` : ""} · ${(result.format || "m4b").toUpperCase()} · ${formatBytes(result.sizeBytes)}`
              : `${result.segments || 0} frases dobladas${result.durationSeconds ? ` · ${formatClock(result.durationSeconds)}` : ""} · ${formatBytes(result.sizeBytes)}`}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => void download("file")} disabled={downloading !== null} className={SECONDARY_BUTTON}>
              {downloading === "file" ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Download className="mr-1.5 h-3.5 w-3.5" />}Descargar
            </Button>
            {job.kind === "dub" && (
              <Button type="button" variant="ghost" size="sm" onClick={() => void download("srt")} disabled={downloading !== null} className={SECONDARY_BUTTON}>
                {downloading === "srt" ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Download className="mr-1.5 h-3.5 w-3.5" />}Subtítulos .srt
              </Button>
            )}
            {job.chatId && onOpenChat && (
              <Button type="button" variant="ghost" size="sm" onClick={() => onOpenChat(job)} className={SECONDARY_BUTTON}>
                <MessageSquareText className="mr-1.5 h-3.5 w-3.5" />Ver en el chat
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

// ── Dub ───────────────────────────────────────────────────────────────────

function DubPanel({ status, voices, selectedVoiceId, language, chatFiles, ensureChatId, onJobStarted, activeJob }: {
  status: VoiceStudioStatus | null
  voices: VoiceStudioVoice[]
  selectedVoiceId: string | null
  language: string
  chatFiles?: VoiceStudioChatFile[]
  ensureChatId?: () => Promise<string | null>
  onJobStarted: (job: VoiceStudioJob) => void
  activeJob: VoiceStudioJob | null
}) {
  const [file, setFile] = React.useState<File | null>(null)
  const [chatFileId, setChatFileId] = React.useState("")
  const [target, setTarget] = React.useState(DUB_TARGET_LANGUAGES.includes(language as (typeof DUB_TARGET_LANGUAGES)[number]) && language !== "Spanish" ? "Spanish" : language === "Spanish" ? "English" : "Spanish")
  const [source, setSource] = React.useState("Auto")
  const [voiceMode, setVoiceMode] = React.useState<"auto" | "mine">(selectedVoiceId ? "mine" : "auto")
  const [voiceId, setVoiceId] = React.useState(selectedVoiceId || "")
  const [keepBackground, setKeepBackground] = React.useState(true)
  const [speakers, setSpeakers] = React.useState("0")
  const [starting, setStarting] = React.useState(false)
  const mediaFiles = React.useMemo(() => (chatFiles || []).filter((f) => /^(video|audio)\//.test(f.mimeType || "") || /\.(mp4|mov|mkv|webm|m4v|mp3|wav|m4a|ogg|opus|flac)$/i.test(f.name)), [chatFiles])
  const directLimit = (status?.limits?.directMediaMb || 95) * MB

  const start = async () => {
    if (!file && !chatFileId) { toast.error("Elige un vídeo o audio para doblar"); return }
    if (file && file.size > directLimit) { toast.error(`Para archivos de más de ${Math.round(directLimit / MB)} MB, adjúntalo primero en el chat y elígelo aquí.`); return }
    setStarting(true)
    try {
      const chatId = ensureChatId ? await ensureChatId() : null
      const res = await apiClient.startVoiceStudioDub({
        media: file || undefined,
        filename: file?.name,
        fileId: file ? undefined : chatFileId,
        targetLanguage: target,
        sourceLanguage: source !== "Auto" ? source : undefined,
        voiceId: voiceMode === "mine" && voiceId ? voiceId : null,
        numSpeakers: Number(speakers) > 0 ? Number(speakers) : null,
        keepBackground,
        chatId,
      })
      toast.success("Doblaje en marcha. Te avisamos cuando esté listo.")
      onJobStarted(res.job)
      setFile(null)
      setChatFileId("")
    } catch (err) {
      toast.error(errorMessage(err, "No se pudo iniciar el doblaje"))
    } finally {
      setStarting(false)
    }
  }

  return (
    <div className="space-y-4">
      <SectionTitle icon={Clapperboard} title="Doblar vídeo o audio" subtitle="Transcribe, traduce y vuelve a grabar cada frase con la voz original clonada (o con tu voz). Conserva la música y el ambiente." />
      {activeJob && <JobCard job={activeJob} compact />}
      <div className={cn(CARD_CLASS, "space-y-3")}>
        <FilePicker
          accept="video/*,audio/*,.mkv,.mov"
          file={file}
          onFile={(f) => { setFile(f); if (f) setChatFileId("") }}
          hint={`Vídeo o audio hasta ${status?.limits?.directMediaMb || 95} MB en subida directa · más grandes: adjúntalos en el chat`}
          chatFiles={mediaFiles}
          chatFileId={chatFileId}
          onChatFile={setChatFileId}
          disabled={starting}
        />
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label className="text-[12px] text-zinc-700 dark:text-white/75">Doblar al</Label>
            <NativeSelect aria-label="Idioma de destino" value={target} onChange={setTarget} options={DUB_TARGET_LANGUAGES.map((l) => ({ value: l, label: languageLabel(l) }))} />
          </div>
          <div className="space-y-1.5">
            <Label className="text-[12px] text-zinc-700 dark:text-white/75">Idioma original</Label>
            <NativeSelect aria-label="Idioma original" value={source} onChange={setSource} options={[{ value: "Auto", label: "Detectar automáticamente" }, ...DUB_TARGET_LANGUAGES.map((l) => ({ value: l, label: languageLabel(l) }))]} />
          </div>
          <div className="space-y-1.5">
            <Label className="text-[12px] text-zinc-700 dark:text-white/75">Voz del doblaje</Label>
            <NativeSelect
              aria-label="Voz del doblaje"
              value={voiceMode === "auto" ? "auto" : voiceId || "auto"}
              onChange={(v) => { if (v === "auto") { setVoiceMode("auto"); setVoiceId("") } else { setVoiceMode("mine"); setVoiceId(v) } }}
              options={[{ value: "auto", label: "Clonar a cada hablante original (recomendado)" }, ...voices.map((v) => ({ value: v.id, label: `Mi voz: ${v.name}` }))]}
            />
          </div>
          <div className="space-y-1.5">
            <Label className="text-[12px] text-zinc-700 dark:text-white/75">Hablantes</Label>
            <NativeSelect aria-label="Número de hablantes" value={speakers} onChange={setSpeakers} options={[{ value: "0", label: "Detectar automáticamente" }, { value: "1", label: "1 hablante" }, { value: "2", label: "2 hablantes" }, { value: "3", label: "3 hablantes" }, { value: "4", label: "4 hablantes" }]} />
          </div>
        </div>
        <label className="flex items-center justify-between gap-3 rounded-xl border border-zinc-200 px-3 py-2.5 dark:border-white/12">
          <span className="text-[12.5px] text-zinc-800 dark:text-white/85">Conservar música y sonido ambiente</span>
          <Switch checked={keepBackground} onCheckedChange={setKeepBackground} />
        </label>
        <div className="flex items-center justify-between gap-3">
          <p className="text-[11.5px] text-zinc-500 dark:text-white/55">Tarda unos minutos por cada minuto de vídeo. El resultado aparece en el chat y en «Trabajos».</p>
          <Button type="button" onClick={() => void start()} disabled={starting || !status?.ok || isActiveJob(activeJob)} className={PRIMARY_BUTTON}>
            {starting ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Clapperboard className="mr-1.5 h-4 w-4" />}
            Doblar
          </Button>
        </div>
      </div>
    </div>
  )
}

// ── Transcribe ────────────────────────────────────────────────────────────

function TranscribePanel({ status, language, languageOptions, chatFiles, onInsertText }: {
  status: VoiceStudioStatus | null
  language: string
  languageOptions: readonly string[]
  chatFiles?: VoiceStudioChatFile[]
  onInsertText?: (text: string) => void
}) {
  const [file, setFile] = React.useState<File | null>(null)
  const [chatFileId, setChatFileId] = React.useState("")
  const [lang, setLang] = React.useState(language || "Auto")
  const [working, setWorking] = React.useState(false)
  const [result, setResult] = React.useState<{ text: string; srt: string; language: string | null; duration: number | null; segments: Array<{ start: number; end: number; text: string }> } | null>(null)
  const [copied, setCopied] = React.useState(false)
  const mediaFiles = React.useMemo(() => (chatFiles || []).filter((f) => /^(video|audio)\//.test(f.mimeType || "") || /\.(mp4|mov|mkv|webm|m4v|mp3|wav|m4a|ogg|opus|flac)$/i.test(f.name)), [chatFiles])
  const directLimit = (status?.limits?.directMediaMb || 95) * MB

  const run = async () => {
    if (!file && !chatFileId) { toast.error("Elige un audio o vídeo para transcribir"); return }
    if (file && file.size > directLimit) { toast.error(`Para archivos de más de ${Math.round(directLimit / MB)} MB, adjúntalo primero en el chat y elígelo aquí.`); return }
    setWorking(true)
    setResult(null)
    try {
      const res = await apiClient.transcribeWithVoiceStudio({ media: file || undefined, filename: file?.name, fileId: file ? undefined : chatFileId, language: lang !== "Auto" ? lang : undefined })
      setResult({ text: res.text, srt: res.srt, language: res.language, duration: res.duration, segments: res.segments || [] })
    } catch (err) {
      toast.error(errorMessage(err, "No se pudo transcribir"))
    } finally {
      setWorking(false)
    }
  }

  const copy = async () => {
    if (!result) return
    try {
      await navigator.clipboard.writeText(result.text)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    } catch {
      toast.error("No se pudo copiar")
    }
  }

  return (
    <div className="space-y-4">
      <SectionTitle icon={FileAudio} title="Transcribir" subtitle="Reconocimiento de voz de alta precisión con marcas de tiempo. Descarga el texto o los subtítulos .srt." />
      <div className={cn(CARD_CLASS, "space-y-3")}>
        <FilePicker
          accept="audio/*,video/*,.mkv,.mov"
          file={file}
          onFile={(f) => { setFile(f); if (f) setChatFileId("") }}
          hint={`Audio o vídeo hasta ${status?.limits?.directMediaMb || 95} MB · más grandes: adjúntalos en el chat`}
          chatFiles={mediaFiles}
          chatFileId={chatFileId}
          onChatFile={setChatFileId}
          disabled={working}
        />
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <div className="flex-1 space-y-1.5">
            <Label className="text-[12px] text-zinc-700 dark:text-white/75">Idioma</Label>
            <NativeSelect aria-label="Idioma del audio" value={lang} onChange={setLang} options={[{ value: "Auto", label: "Detectar automáticamente" }, ...languageOptions.map((l) => ({ value: l, label: languageLabel(l) }))]} />
          </div>
          <Button type="button" onClick={() => void run()} disabled={working || !status?.ok} className={PRIMARY_BUTTON}>
            {working ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <FileAudio className="mr-1.5 h-4 w-4" />}
            {working ? "Transcribiendo…" : "Transcribir"}
          </Button>
        </div>
      </div>
      {result && (
        <div className={cn(CARD_CLASS, "space-y-3")}>
          <p className="text-[12px] text-zinc-500 dark:text-white/60">
            {result.language ? `Idioma: ${languageLabel(result.language)} · ` : ""}{result.duration ? `${formatClock(result.duration)} · ` : ""}{result.segments.length} segmentos · {result.text.length.toLocaleString("es")} caracteres
          </p>
          <Textarea readOnly value={result.text} rows={8} className={cn(FIELD_CLASS, "h-auto min-h-[160px] resize-y font-normal leading-relaxed")} />
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => void copy()} className={SECONDARY_BUTTON}>{copied ? <Check className="mr-1.5 h-3.5 w-3.5" /> : null}{copied ? "Copiado" : "Copiar texto"}</Button>
            {onInsertText && (
              <Button type="button" variant="ghost" size="sm" onClick={() => onInsertText(result.text)} className={SECONDARY_BUTTON}><MessageSquareText className="mr-1.5 h-3.5 w-3.5" />Insertar en el chat</Button>
            )}
            <Button type="button" variant="ghost" size="sm" onClick={() => triggerDownload(new Blob([result.text], { type: "text/plain;charset=utf-8" }), "transcripcion.txt")} className={SECONDARY_BUTTON}><Download className="mr-1.5 h-3.5 w-3.5" />.txt</Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => triggerDownload(new Blob([result.srt], { type: "text/plain;charset=utf-8" }), "transcripcion.srt")} className={SECONDARY_BUTTON}><Download className="mr-1.5 h-3.5 w-3.5" />.srt</Button>
          </div>
        </div>
      )}
    </div>
  )
}

// ── Audiobook ─────────────────────────────────────────────────────────────

function AudiobookPanel({ status, voices, selectedVoiceId, language, languageOptions, chatFiles, ensureChatId, onJobStarted, activeJob }: {
  status: VoiceStudioStatus | null
  voices: VoiceStudioVoice[]
  selectedVoiceId: string | null
  language: string
  languageOptions: readonly string[]
  chatFiles?: VoiceStudioChatFile[]
  ensureChatId?: () => Promise<string | null>
  onJobStarted: (job: VoiceStudioJob) => void
  activeJob: VoiceStudioJob | null
}) {
  const [mode, setMode] = React.useState<"text" | "file">("text")
  const [text, setText] = React.useState("")
  const [file, setFile] = React.useState<File | null>(null)
  const [chatFileId, setChatFileId] = React.useState("")
  const [title, setTitle] = React.useState("")
  const [author, setAuthor] = React.useState("")
  const [voiceId, setVoiceId] = React.useState(selectedVoiceId || "")
  const [lang, setLang] = React.useState(language || "Spanish")
  const [format, setFormat] = React.useState<"m4b" | "mp3">("m4b")
  const [starting, setStarting] = React.useState(false)
  const bookFiles = React.useMemo(() => (chatFiles || []).filter((f) => /\.(txt|md|markdown|epub|pdf)$/i.test(f.name) || /^(text\/|application\/(pdf|epub))/.test(f.mimeType || "")), [chatFiles])

  const start = async () => {
    if (mode === "text" && text.trim().length < 20) { toast.error("Pega el texto del libro (al menos unas líneas)"); return }
    if (mode === "file" && !file && !chatFileId) { toast.error("Sube un .txt, .md, .epub o .pdf"); return }
    setStarting(true)
    try {
      const chatId = ensureChatId ? await ensureChatId() : null
      const res = await apiClient.startVoiceStudioAudiobook({
        text: mode === "text" ? text : undefined,
        file: mode === "file" && file ? file : undefined,
        filename: file?.name,
        fileId: mode === "file" && !file ? chatFileId : undefined,
        title: title.trim() || undefined,
        author: author.trim() || undefined,
        voiceId: voiceId || null,
        language: lang,
        format,
        chatId,
      })
      toast.success("Audiolibro en marcha. Te avisamos cuando esté listo.")
      onJobStarted(res.job)
      setText("")
      setFile(null)
      setChatFileId("")
    } catch (err) {
      toast.error(errorMessage(err, "No se pudo iniciar el audiolibro"))
    } finally {
      setStarting(false)
    }
  }

  return (
    <div className="space-y-4">
      <SectionTitle icon={BookAudio} title="Audiolibro" subtitle="Convierte un libro o un texto largo en un audiolibro por capítulos (M4B con marcadores o MP3)." />
      {activeJob && <JobCard job={activeJob} compact />}
      <div className={cn(CARD_CLASS, "space-y-3")}>
        <div className="flex gap-1 rounded-full bg-zinc-100 p-1 dark:bg-white/[0.06]">
          {(["text", "file"] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => setMode(m)}
              className={cn("flex-1 rounded-full px-3 py-1.5 text-[12.5px] font-semibold transition-colors", mode === m ? "bg-zinc-950 text-white dark:bg-white dark:text-zinc-950" : "text-zinc-600 hover:text-zinc-900 dark:text-white/65 dark:hover:text-white")}
            >
              {m === "text" ? "Pegar texto" : "Subir libro"}
            </button>
          ))}
        </div>
        {mode === "text" ? (
          <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={8} maxLength={400000} placeholder={"# Capítulo 1\nHabía una vez…\n\n# Capítulo 2\n…  (los títulos con # separan capítulos; también puedes pegar el texto sin marcas)"} className={cn(FIELD_CLASS, "h-auto min-h-[170px] resize-y leading-relaxed")} />
        ) : (
          <FilePicker
            accept=".txt,.md,.markdown,.epub,.pdf,text/plain,text/markdown,application/epub+zip,application/pdf"
            file={file}
            onFile={(f) => { setFile(f); if (f) setChatFileId("") }}
            hint={`.txt, .md, .epub o .pdf hasta ${status?.limits?.bookFileMb || 64} MB`}
            chatFiles={bookFiles}
            chatFileId={chatFileId}
            onChatFile={setChatFileId}
            disabled={starting}
          />
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label className="text-[12px] text-zinc-700 dark:text-white/75">Título</Label>
            <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={160} placeholder="Nombre del audiolibro" className={FIELD_CLASS} />
          </div>
          <div className="space-y-1.5">
            <Label className="text-[12px] text-zinc-700 dark:text-white/75">Autor <span className="font-normal text-zinc-500">(opcional)</span></Label>
            <Input value={author} onChange={(e) => setAuthor(e.target.value)} maxLength={160} placeholder="Autor o narrador" className={FIELD_CLASS} />
          </div>
          <div className="space-y-1.5">
            <Label className="text-[12px] text-zinc-700 dark:text-white/75">Voz</Label>
            <NativeSelect aria-label="Voz del audiolibro" value={voiceId} onChange={setVoiceId} options={[{ value: "", label: "Voz predeterminada de Sira" }, ...voices.map((v) => ({ value: v.id, label: `Mi voz: ${v.name}` }))]} />
          </div>
          <div className="space-y-1.5">
            <Label className="text-[12px] text-zinc-700 dark:text-white/75">Idioma</Label>
            <NativeSelect aria-label="Idioma del audiolibro" value={lang} onChange={setLang} options={languageOptions.map((l) => ({ value: l, label: languageLabel(l) }))} />
          </div>
        </div>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex gap-1 rounded-full bg-zinc-100 p-1 dark:bg-white/[0.06]">
            {(["m4b", "mp3"] as const).map((f) => (
              <button key={f} type="button" onClick={() => setFormat(f)} className={cn("rounded-full px-3 py-1.5 text-[12px] font-semibold uppercase transition-colors", format === f ? "bg-zinc-950 text-white dark:bg-white dark:text-zinc-950" : "text-zinc-600 hover:text-zinc-900 dark:text-white/65 dark:hover:text-white")}>{f}</button>
            ))}
            <span className="self-center px-2 text-[11.5px] text-zinc-500 dark:text-white/55">{format === "m4b" ? "capítulos navegables (Apple Books, Audible)" : "compatible con todo"}</span>
          </div>
          <Button type="button" onClick={() => void start()} disabled={starting || !status?.ok || isActiveJob(activeJob)} className={PRIMARY_BUTTON}>
            {starting ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <BookAudio className="mr-1.5 h-4 w-4" />}
            Crear audiolibro
          </Button>
        </div>
      </div>
    </div>
  )
}

// ── Jobs ──────────────────────────────────────────────────────────────────

function JobsPanel({ jobs, loading, onRefresh, onCancel, onOpenChat }: { jobs: VoiceStudioJob[]; loading: boolean; onRefresh: () => void; onCancel: (job: VoiceStudioJob) => void; onOpenChat: (job: VoiceStudioJob) => void }) {
  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3">
        <SectionTitle icon={ListChecks} title="Trabajos" subtitle="Doblajes y audiolibros en curso o terminados. Los resultados también quedan en el chat." />
        <Button type="button" variant="ghost" size="sm" onClick={onRefresh} className={SECONDARY_BUTTON}><RefreshCw className={cn("mr-1.5 h-3.5 w-3.5", loading && "animate-spin")} />Actualizar</Button>
      </div>
      {jobs.length === 0 ? (
        <div className={cn(CARD_CLASS, "text-center text-[13px] text-zinc-500 dark:text-white/60")}>Todavía no has lanzado ningún trabajo.</div>
      ) : (
        <div className="space-y-3">
          {jobs.map((job) => <JobCard key={job.id} job={job} onCancel={onCancel} onOpenChat={onOpenChat} />)}
        </div>
      )}
    </div>
  )
}

// ── Modal ─────────────────────────────────────────────────────────────────

export default function VoiceStudioModal({
  open,
  onOpenChange,
  initialTab = "voices",
  selectedVoiceId,
  onSelectVoice,
  language,
  languageOptions,
  chatFiles,
  ensureChatId,
  onJobFinished,
  onInsertText,
  catalogVoiceId,
  onSelectCatalogVoice,
}: VoiceStudioModalProps) {
  const [tab, setTab] = React.useState<VoiceStudioTab>(initialTab)
  const [status, setStatus] = React.useState<VoiceStudioStatus | null>(null)
  const [voices, setVoices] = React.useState<VoiceStudioVoice[]>([])
  const [voicesLoading, setVoicesLoading] = React.useState(false)
  const [jobs, setJobs] = React.useState<VoiceStudioJob[]>([])
  const [jobsLoading, setJobsLoading] = React.useState(false)
  const finishedRef = React.useRef<Set<string>>(new Set())
  const knownActiveRef = React.useRef<Set<string>>(new Set())

  React.useEffect(() => {
    if (open) setTab(initialTab)
  }, [open, initialTab])

  const loadStatus = React.useCallback(async () => {
    try {
      setStatus(await apiClient.getVoiceStudioStatus())
    } catch {
      setStatus({ configured: false, ok: false, status: "unreachable" })
    }
  }, [])

  const loadVoices = React.useCallback(async () => {
    setVoicesLoading(true)
    try {
      const res = await apiClient.listVoiceStudioVoices()
      setVoices(Array.isArray(res?.voices) ? res.voices : [])
    } catch {
      /* keep the previous list */
    } finally {
      setVoicesLoading(false)
    }
  }, [])

  const loadJobs = React.useCallback(async () => {
    setJobsLoading(true)
    try {
      const res = await apiClient.listVoiceStudioJobs()
      const list = Array.isArray(res?.jobs) ? res.jobs : []
      setJobs(list)
      for (const job of list) {
        if (isActiveJob(job)) {
          knownActiveRef.current.add(job.id)
        } else if (knownActiveRef.current.has(job.id) && !finishedRef.current.has(job.id)) {
          finishedRef.current.add(job.id)
          knownActiveRef.current.delete(job.id)
          if (job.status === "done") toast.success(job.kind === "audiobook" ? "Tu audiolibro está listo" : "Tu doblaje está listo")
          else if (job.status === "failed") toast.error(job.error || "El trabajo falló")
          onJobFinished?.(job)
        }
      }
    } catch {
      /* keep the previous list */
    } finally {
      setJobsLoading(false)
    }
  }, [onJobFinished])

  React.useEffect(() => {
    if (!open) return
    void loadStatus()
    void loadVoices()
    void loadJobs()
  }, [open, loadStatus, loadVoices, loadJobs])

  const hasActive = jobs.some(isActiveJob)
  React.useEffect(() => {
    if (!hasActive) return
    const timer = window.setInterval(() => { void loadJobs() }, 4000)
    return () => window.clearInterval(timer)
  }, [hasActive, loadJobs])

  const handleJobStarted = React.useCallback((job: VoiceStudioJob) => {
    knownActiveRef.current.add(job.id)
    setJobs((prev) => [job, ...prev.filter((j) => j.id !== job.id)])
    window.setTimeout(() => { void loadJobs() }, 1500)
  }, [loadJobs])

  const cancelJob = React.useCallback(async (job: VoiceStudioJob) => {
    try {
      await apiClient.cancelVoiceStudioJob(job.id)
      await loadJobs()
    } catch (err) {
      toast.error(errorMessage(err, "No se pudo cancelar"))
    }
  }, [loadJobs])

  const openChat = React.useCallback((job: VoiceStudioJob) => {
    onJobFinished?.(job)
    onOpenChange(false)
  }, [onJobFinished, onOpenChange])

  const activeDub = jobs.find((j) => j.kind === "dub" && isActiveJob(j)) || null
  const activeAudiobook = jobs.find((j) => j.kind === "audiobook" && isActiveJob(j)) || null
  const ready = Boolean(status?.ok)

  if (open && tab === "voices") return <VoicesPanel status={status} voices={voices} loading={voicesLoading} selectedVoiceId={selectedVoiceId} onSelectVoice={onSelectVoice} language={language} languageOptions={languageOptions} onVoicesChange={loadVoices} onClose={() => onOpenChange(false)} onOpenTab={setTab} catalogVoiceId={catalogVoiceId} onSelectCatalogVoice={onSelectCatalogVoice} />

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[92dvh] w-[min(100vw-1rem,60rem)] max-w-none flex-col gap-0 overflow-hidden rounded-3xl border-zinc-200 bg-white p-0 text-zinc-900 shadow-2xl dark:border-white/12 dark:bg-zinc-950 dark:text-white sm:max-w-none">
        <DialogHeader className="border-b border-zinc-200/80 px-5 py-4 text-left dark:border-white/10">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <DialogTitle className="flex items-center gap-2 text-[17px] font-semibold tracking-tight">
              <AudioLines className="h-5 w-5" />
              Estudio de voz · {SIRA_VOZ_LABEL}
            </DialogTitle>
            <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-semibold", ready ? "bg-zinc-950 text-white dark:bg-white dark:text-zinc-950" : "bg-zinc-200 text-zinc-700 dark:bg-white/10 dark:text-white/70")} data-testid="voice-studio-status">
              {status == null ? "Conectando…" : ready ? "Gratis · 100 % local" : status.status === "starting" ? "Arrancando el motor…" : "No disponible"}
            </span>
          </div>
          <DialogDescription className="text-[12.5px] text-zinc-500 dark:text-white/60">{SIRA_VOZ_TAGLINE} Sin registros ni suscripciones. +600 idiomas.</DialogDescription>
        </DialogHeader>
        <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
          <nav className="flex shrink-0 gap-1 overflow-x-auto border-b border-zinc-200/80 px-3 py-2 dark:border-white/10 sm:w-52 sm:flex-col sm:overflow-visible sm:border-b-0 sm:border-r sm:px-3 sm:py-4" aria-label="Secciones del estudio de voz">
            {TABS.map(({ id, label, icon: Icon, hint }) => (
              <button
                key={id}
                type="button"
                onClick={() => setTab(id)}
                data-testid={`voice-studio-tab-${id}`}
                className={cn(
                  "flex shrink-0 items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[13px] font-semibold transition-colors",
                  tab === id ? "bg-zinc-950 text-white dark:bg-white dark:text-zinc-950" : "text-zinc-700 hover:bg-zinc-100 dark:text-white/75 dark:hover:bg-white/[0.06]",
                )}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span className="min-w-0">
                  <span className="block leading-tight">{label}</span>
                  <span className={cn("hidden text-[11px] font-normal leading-tight sm:block", tab === id ? "text-white/70 dark:text-zinc-600" : "text-zinc-500 dark:text-white/50")}>{hint}</span>
                </span>
              </button>
            ))}
          </nav>
          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-6 sm:py-5">
            {status && !status.configured && (
              <div className="mb-4 rounded-2xl border border-zinc-200 bg-zinc-50 px-4 py-3 text-[12.5px] text-zinc-700 dark:border-white/12 dark:bg-white/[0.04] dark:text-white/75">
                Sira Voz todavía no está activado en este servidor. Cuando el motor local esté en marcha, aquí podrás clonar voces, doblar vídeos, transcribir y crear audiolibros gratis.
              </div>
            )}
            {status && status.configured && !status.ok && (
              <div className="mb-4 flex items-center gap-2 rounded-2xl border border-zinc-200 bg-zinc-50 px-4 py-3 text-[12.5px] text-zinc-700 dark:border-white/12 dark:bg-white/[0.04] dark:text-white/75">
                <Loader2 className="h-4 w-4 animate-spin" />
                {status.status === "starting" ? "El motor de voz está arrancando. Suele tardar uno o dos minutos." : "El motor de voz no responde. Intenta de nuevo en unos segundos."}
                <button type="button" onClick={() => void loadStatus()} className="ml-auto text-[12px] font-semibold underline-offset-2 hover:underline">Reintentar</button>
              </div>
            )}
            {tab === "dub" && (
              <DubPanel status={status} voices={voices} selectedVoiceId={selectedVoiceId} language={language} chatFiles={chatFiles} ensureChatId={ensureChatId} onJobStarted={handleJobStarted} activeJob={activeDub} />
            )}
            {tab === "transcribe" && (
              <TranscribePanel status={status} language={language} languageOptions={languageOptions} chatFiles={chatFiles} onInsertText={onInsertText ? (text) => { onInsertText(text); onOpenChange(false) } : undefined} />
            )}
            {tab === "audiobook" && (
              <AudiobookPanel status={status} voices={voices} selectedVoiceId={selectedVoiceId} language={language} languageOptions={languageOptions} chatFiles={chatFiles} ensureChatId={ensureChatId} onJobStarted={handleJobStarted} activeJob={activeAudiobook} />
            )}
            {tab === "jobs" && (
              <JobsPanel jobs={jobs} loading={jobsLoading} onRefresh={() => void loadJobs()} onCancel={(job) => void cancelJob(job)} onOpenChat={openChat} />
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

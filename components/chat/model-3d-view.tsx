"use client"

/** A 3D model in an answer: it is turned with a finger, seen large, put in the room and downloaded. */

import * as React from "react"
import { Download, Loader2, Maximize2, ScanEye, X } from "lucide-react"
import { IMAGE_FRAME_WIDTH, imageFrame } from "@/components/ImageGenerationEffect"
import { ClaudeAsterisk } from "@/components/claude-asterisk"
import { DOCUMENT_ACTION_CLASS, DOCUMENT_ACTION_ICON_CLASS } from "@/components/doc/document-artifact-chrome"
import { notifyDownloadFailure } from "@/components/doc/version-notice"
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { apiClient } from "@/lib/api"
import { fetchWithPresignRetry } from "@/lib/attachment-url"
import { androidRoom, roomViewer, sizeInWords, type Model3d } from "@/lib/chat/models-3d"
import type { Stage } from "@/lib/chat/model-3d-stage"
import { downloadFile } from "@/lib/download-utils"
import { cn, downloadUrlAsFile } from "@/lib/utils"

const SHAPE = { width: 4, height: 3 }
/** A model far from what is seen gives back the memory of the screen: browsers keep only a few alive. */
const NEAR = "600px 0px"
const TURNED_KEY = "sira:model3d-turned"
const A_STEP = 0.26
const STEPS: Record<string, [number, number]> = { ArrowLeft: [-A_STEP, 0], ArrowRight: [A_STEP, 0], ArrowUp: [0, A_STEP], ArrowDown: [0, -A_STEP] }

const TYPES = [
  { type: "glb", name: "GLB", what: "Para verlo y usarlo en cualquier programa 3D" },
  { type: "stl", name: "STL", what: "Para imprimirlo en 3D" },
  { type: "obj", name: "OBJ", what: "Para editarlo" },
] as const

/** They already know that it turns. */
let turned: boolean | null = null
const knowsItTurns = () => {
  if (turned === null) { try { turned = localStorage.getItem(TURNED_KEY) === "1" } catch { turned = false } }
  return turned
}
const learnsItTurns = () => {
  turned = true
  try { localStorage.setItem(TURNED_KEY, "1") } catch { /* it is only shown again */ }
}

function useInView(ref: React.RefObject<HTMLElement>, margin: string) {
  const [inView, setInView] = React.useState(false)
  React.useEffect(() => {
    if (!ref.current) return
    const observer = new IntersectionObserver((entries) => setInView(entries[entries.length - 1].isIntersecting), { rootMargin: margin })
    observer.observe(ref.current)
    return () => observer.disconnect()
  }, [ref, margin])
  return inView
}

interface StageProps {
  model: Model3d
  large?: boolean
  /** Another one shows it now. */
  paused?: boolean
  onSize?: (size: string) => void
  /** It is no longer on the page. */
  onGone?: () => void
  stageRef?: React.MutableRefObject<Stage | null>
  className?: string
}

function ModelStage({ model, large = false, paused = false, onSize, onGone, stageRef, className }: StageProps) {
  const hostRef = React.useRef<HTMLDivElement>(null)
  const ownRef = React.useRef<Stage | null>(null)
  const near = useInView(hostRef, NEAR)
  const seen = useInView(hostRef, "0px")
  const [state, setState] = React.useState<"loading" | "ready" | "failed">("loading")
  const [again, setAgain] = React.useState(0)
  const [asItWas, setAsItWas] = React.useState<string | null>(null)
  const [hint, setHint] = React.useState(false)
  const sizeRef = React.useRef(onSize)
  sizeRef.current = onSize

  React.useEffect(() => {
    const host = hostRef.current
    if (!near || !host) return
    const leaving = new AbortController()
    let stage: Stage | null = null
    setState("loading")
    void (async () => {
      const [{ openStage }, response] = await Promise.all([import("@/lib/chat/model-3d-stage"), fetchWithPresignRetry(model.url)])
      if (!response.ok) throw new Error(`the model answered ${response.status}`)
      const file = await response.arrayBuffer()
      if (leaving.signal.aborted) return
      const opened = await openStage(host, file, {
        large,
        still: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
        onTaken: () => { learnsItTurns(); setHint(false) },
      })
      if (leaving.signal.aborted) return opened.close()
      stage = opened
      ownRef.current = opened
      if (stageRef) stageRef.current = opened
      sizeRef.current?.(sizeInWords(opened.size))
      setHint(!knowsItTurns())
      setState("ready")
    })().catch((error) => {
      if (leaving.signal.aborted) return
      console.warn("[model-3d]", error)
      setState("failed")
    })
    return () => {
      leaving.abort()
      if (!stage) return
      if (!large) setAsItWas(stage.picture()) // the large one goes away with its window
      setState("loading")
      stage.close()
      ownRef.current = null
      if (stageRef) stageRef.current = null
    }
  }, [near, again, large, model.url, stageRef])

  const goneRef = React.useRef(onGone)
  goneRef.current = onGone
  React.useEffect(() => () => goneRef.current?.(), [])

  React.useEffect(() => { ownRef.current?.rest(paused || !seen) }, [paused, seen, state])

  const shown = asItWas || model.posterUrl
  return (
    <div
      ref={hostRef}
      role="group"
      aria-roledescription="modelo 3D"
      aria-label={`${model.title}. Gíralo arrastrando o con las flechas.`}
      aria-busy={state === "loading"}
      tabIndex={0}
      onKeyDown={(event) => {
        const step = STEPS[event.key]
        if (!step || !ownRef.current) return
        event.preventDefault()
        ownRef.current.turn(...step)
      }}
      className={cn("relative isolate select-none overflow-hidden bg-gradient-to-b from-neutral-50 to-neutral-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring", state === "ready" && "cursor-grab active:cursor-grabbing", className)}
    >
      {state !== "ready" && shown && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={shown} alt="" draggable={false} className={cn("absolute inset-0 h-full w-full object-contain", !asItWas && "p-[12%] opacity-40 blur-[1px]")} />
      )}
      {state === "loading" && !asItWas && (
        <div role="status" className="absolute inset-0 z-10 grid place-items-center">
          <span className="flex items-center gap-2 rounded-full bg-background/85 px-3 py-1.5 text-xs text-foreground shadow-sm">
            <ClaudeAsterisk size={14} active /> Cargando el modelo 3D…
          </span>
        </div>
      )}
      {state === "failed" && (
        <div role="alert" className="absolute inset-0 z-10 grid place-items-center p-4">
          <span className="flex flex-col items-center gap-2 rounded-xl bg-background/90 px-4 py-3 text-center text-xs text-foreground shadow-sm">
            No se pudo mostrar el modelo aquí. Puedes descargarlo.
            <button type="button" onClick={() => setAgain((count) => count + 1)} className="rounded-md px-2 py-1 font-medium underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">Reintentar</button>
          </span>
        </div>
      )}
      {state === "ready" && hint && (
        <span aria-hidden className="pointer-events-none absolute bottom-3 left-1/2 z-10 -translate-x-1/2 whitespace-nowrap rounded-full bg-foreground/75 px-3 py-1 text-[11px] font-medium text-background">
          Arrástralo para girarlo
        </span>
      )}
    </div>
  )
}

function ModelActions({ model, stageRef, onLarge }: { model: Model3d; stageRef: React.MutableRefObject<Stage | null>; onLarge?: () => void }) {
  const [doing, setDoing] = React.useState<string | null>(null)
  const [room, setRoom] = React.useState<ReturnType<typeof roomViewer>>(null)
  React.useEffect(() => setRoom(roomViewer()), [])

  const download = async (type: (typeof TYPES)[number]["type"]) => {
    setDoing("download")
    try {
      if (type === "glb") await downloadUrlAsFile(model.url, model.name)
      else downloadFile(await apiClient.downloadModel3d(model.fileId, type), model.name.replace(/\.glb$/i, `.${type}`))
    } catch (error) {
      notifyDownloadFailure(error, "No se pudo descargar el modelo")
    } finally { setDoing(null) }
  }
  const inTheRoom = async () => {
    if (room === "android") { window.location.href = androidRoom(new URL(model.url, window.location.href).href, model.title, window.location.href); return }
    if (!stageRef.current) return
    setDoing("room")
    try {
      const url = URL.createObjectURL(new Blob([await stageRef.current.forIphone()], { type: "model/vnd.usdz+zip" }))
      // Safari opens it in the room when the link holds a picture.
      const link = document.createElement("a")
      link.rel = "ar"
      link.href = url
      link.download = model.name.replace(/\.glb$/i, ".usdz")
      link.style.display = "none"
      link.append(document.createElement("img"))
      document.body.append(link)
      link.click()
      link.remove()
      setTimeout(() => URL.revokeObjectURL(url), 60_000)
    } catch (error) {
      notifyDownloadFailure(error, "No se pudo abrir en tu espacio")
    } finally { setDoing(null) }
  }

  return (
    <div className="flex shrink-0 items-center">
      {room && (
        <button type="button" className={DOCUMENT_ACTION_CLASS} onClick={() => void inTheRoom()} disabled={doing === "room"} title="Verlo en tu espacio" aria-label={`Ver en tu espacio: ${model.title}`}>
          {doing === "room" ? <Loader2 aria-hidden className={cn(DOCUMENT_ACTION_ICON_CLASS, "animate-spin")} /> : <ScanEye aria-hidden className={DOCUMENT_ACTION_ICON_CLASS} />}
        </button>
      )}
      {onLarge && (
        <button type="button" className={DOCUMENT_ACTION_CLASS} onClick={onLarge} title="Ampliar" aria-label={`Ampliar: ${model.title}`}>
          <Maximize2 aria-hidden className={DOCUMENT_ACTION_ICON_CLASS} />
        </button>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" className={DOCUMENT_ACTION_CLASS} disabled={doing === "download"} title="Descargar" aria-label={`Descargar: ${model.title}`}>
            {doing === "download" ? <Loader2 aria-hidden className={cn(DOCUMENT_ACTION_ICON_CLASS, "animate-spin")} /> : <Download aria-hidden className={DOCUMENT_ACTION_ICON_CLASS} />}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-64">
          {TYPES.map(({ type, name, what }) => (
            <DropdownMenuItem key={type} onSelect={() => void download(type)} className="flex items-baseline gap-3 py-2">
              <span className="w-8 shrink-0 text-xs font-semibold">{name}</span>
              <span className="text-xs text-muted-foreground">{what}</span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

function ModelCard({ model, count }: { model: Model3d; count: number }) {
  const [size, setSize] = React.useState("")
  const [large, setLarge] = React.useState(false)
  /** Its window is still there while it closes: neither of the two draws then, so that it goes at once. */
  const [closing, setClosing] = React.useState(false)
  const seeLarge = (open: boolean) => { setClosing(!open); setLarge(open) }
  const stageRef = React.useRef<Stage | null>(null)
  const largeRef = React.useRef<Stage | null>(null)
  return (
    <figure data-testid="model-3d" className={IMAGE_FRAME_WIDTH} style={imageFrame(SHAPE, { count })}>
      <ModelStage model={model} paused={large || closing} onSize={setSize} stageRef={stageRef} className="aspect-[4/3] w-full rounded-xl ring-1 ring-inset ring-foreground/10" />
      <div className="mt-1 flex items-center gap-1">
        <figcaption className="min-w-0 flex-1 truncate px-0.5 text-xs text-muted-foreground">
          <span className="font-medium text-foreground">{model.title}</span>{size && ` · ${size}`}
        </figcaption>
        <ModelActions model={model} stageRef={stageRef} onLarge={() => seeLarge(true)} />
      </div>
      <Dialog open={large} onOpenChange={seeLarge}>
        <DialogContent showCloseButton={false} className="flex h-[100dvh] max-w-none flex-col gap-0 border-0 p-0 sm:h-[92dvh] sm:w-[94vw] sm:border">
          <div className="flex items-center gap-1 px-4 pb-2 pt-[max(0.5rem,env(safe-area-inset-top))]">
            <div className="min-w-0 flex-1">
              <DialogTitle className="truncate text-sm font-medium">{model.title}</DialogTitle>
              <DialogDescription className="truncate text-xs">{size || "Modelo 3D"}</DialogDescription>
            </div>
            <ModelActions model={model} stageRef={largeRef} />
            <DialogClose className={DOCUMENT_ACTION_CLASS} title="Cerrar" aria-label="Cerrar">
              <X aria-hidden className={DOCUMENT_ACTION_ICON_CLASS} />
            </DialogClose>
          </div>
          <ModelStage model={model} large paused={closing} onGone={() => setClosing(false)} stageRef={largeRef} className="min-h-0 flex-1 sm:rounded-b-xl" />
        </DialogContent>
      </Dialog>
    </figure>
  )
}

export function Model3dDisplay({ models }: { models: Model3d[] }) {
  return (
    <div className="mt-4 flex flex-wrap items-start gap-3">
      {models.map((model) => <ModelCard key={model.fileId} model={model} count={models.length} />)}
    </div>
  )
}

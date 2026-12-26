"use client"

/* eslint-disable @next/next/no-img-element -- Renders arbitrary user/generated chat image URLs directly without Next Image re-encoding. */

import * as React from "react"
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Film,
  Forward,
  Maximize2,
  MessageSquarePlus,
  Paintbrush,
  Pin,
  PinOff,
  Reply,
  Send,
  Share2,
  X,
  type LucideIcon,
} from "lucide-react"
import { toast } from "sonner"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet"
import { cn, downloadBlob } from "@/lib/utils"
import { authenticatedFetch } from "@/lib/authenticated-fetch"
import {
  type ChatImageActionPayload,
  VIDEO_DURATION_PRESETS,
  dispatchImageForward,
  dispatchImagePrecisionEdit,
  dispatchImageReply,
  dispatchImageToVideo,
  formatVideoDurationEs,
  parseCustomVideoDuration,
} from "@/lib/chat/image-actions"
import {
  PINNED_IMAGES_EVENT,
  type PinnedChatImage,
  isImagePinned,
  togglePinnedImage,
} from "@/lib/chat/pinned-images"

export interface ImageActionMenuProps {
  image: ChatImageActionPayload
  onOpen?: () => void
  className?: string
}

const PANEL_TITLES = { root: "", video: "Duración del video", forward: "Reenviar imagen" }
type MenuPanel = keyof typeof PANEL_TITLES

const PHONE_MAX_WIDTH = 640

async function readPicture(url: string) {
  const response = await authenticatedFetch(url, { credentials: "include" })
  if (!response.ok) throw new Error("No se pudo leer la imagen")
  return response.blob()
}

/** The clipboard only takes PNG: a JPG or a WebP is converted. */
async function pictureAsPng(url: string) {
  const picture = await readPicture(url)
  if (picture.type === "image/png") return picture
  const bitmap = await createImageBitmap(picture)
  const canvas = document.createElement("canvas")
  canvas.width = bitmap.width
  canvas.height = bitmap.height
  canvas.getContext("2d")?.drawImage(bitmap, 0, 0)
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((png) => (png ? resolve(png) : reject(new Error("No se pudo convertir la imagen"))), "image/png")
  })
}

async function copyPicture(image: ChatImageActionPayload) {
  try {
    await navigator.clipboard.write([new ClipboardItem({ "image/png": pictureAsPng(image.url) })])
    toast.success("Imagen copiada")
  } catch {
    toast.error("Este navegador no pudo copiar la imagen. Descárgala.")
  }
}

async function sharePicture(image: ChatImageActionPayload) {
  const name = image.name || "imagen.png"
  try {
    const picture = await readPicture(image.url)
    await navigator.share({ files: [new File([picture], name, { type: picture.type || "image/png" })], title: name })
  } catch (error) {
    if ((error as Error)?.name !== "AbortError") await copyPicture(image)
  }
}

export async function downloadPicture(image: Pick<ChatImageActionPayload, "url" | "name">) {
  try {
    downloadBlob(await readPicture(image.url), image.name || "imagen.png")
  } catch {
    toast.error("No se pudo descargar la imagen")
  }
}

function MenuAction({ icon: Icon, label, opensPanel, onSelect }: {
  icon: LucideIcon
  label: string
  opensPanel?: boolean
  onSelect: () => void
}) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onSelect}
      className="flex min-h-9 w-full items-center gap-3 rounded-lg px-2.5 text-left text-[13px] font-medium outline-none transition-colors hover:bg-accent focus-visible:bg-accent max-sm:min-h-12 max-sm:px-3 max-sm:text-[15px]"
    >
      <Icon aria-hidden="true" className="h-4 w-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {opensPanel && <ChevronRight aria-hidden="true" className="h-4 w-4 shrink-0 text-muted-foreground" />}
    </button>
  )
}

function VideoDuration({ onChoose }: { onChoose: (seconds: number) => void }) {
  const [value, setValue] = React.useState("30")
  const [unit, setUnit] = React.useState<"seconds" | "minutes">("seconds")
  const changeUnit = (next: typeof unit) => {
    setUnit(next)
    if (next === "minutes" && Number(value) > 5) setValue("1")
    if (next === "seconds" && Number(value) <= 5) setValue("30")
  }
  const submit = (event: React.FormEvent) => {
    event.preventDefault()
    const seconds = parseCustomVideoDuration(value, unit)
    if (seconds) onChoose(seconds)
    else toast.error("Indica una duración válida (de 4 segundos hasta 5 minutos).")
  }
  return (
    <div className="space-y-2 px-1 pb-1" data-testid="image-action-video-panel">
      <div className="grid grid-cols-4 gap-1">
        {VIDEO_DURATION_PRESETS.map((preset) => (
          <button
            key={preset.seconds}
            type="button"
            onClick={() => onChoose(preset.seconds)}
            className="h-8 rounded-lg border bg-background text-[12px] font-medium tabular-nums transition-colors hover:bg-foreground hover:text-background max-sm:h-11 max-sm:text-sm"
          >
            {preset.label}
          </button>
        ))}
      </div>
      <form onSubmit={submit} className="flex items-center gap-1.5 border-t pt-2">
        <input
          type="number"
          min={1}
          max={unit === "minutes" ? 5 : 300}
          step={unit === "minutes" ? "0.5" : "1"}
          value={value}
          aria-label="Duración personalizada del video"
          onChange={(event) => setValue(event.target.value)}
          className="h-8 w-16 rounded-lg border bg-background px-2 text-xs tabular-nums outline-none focus:border-foreground max-sm:h-11 max-sm:text-base"
        />
        <div className="inline-flex h-8 rounded-lg border p-0.5 text-[11px] max-sm:h-11 max-sm:text-sm">
          {(["seconds", "minutes"] as const).map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={unit === option}
              onClick={() => changeUnit(option)}
              className={cn("rounded-md px-2 font-medium transition-colors", unit === option ? "bg-foreground text-background" : "text-muted-foreground")}
            >
              {option === "seconds" ? "seg" : "min"}
            </button>
          ))}
        </div>
        <button
          type="submit"
          className="ml-auto h-8 rounded-lg bg-foreground px-3 text-xs font-medium text-background transition-opacity hover:opacity-85 max-sm:h-11 max-sm:text-sm"
        >
          Usar
        </button>
      </form>
    </div>
  )
}

/** Up and down go through the actions, as in every menu. */
function moveBetweenActions(event: React.KeyboardEvent<HTMLElement>) {
  const step = { ArrowDown: 1, ArrowUp: -1 }[event.key]
  const actions = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]'))
  if (!step || !actions.length) return
  event.preventDefault()
  const now = actions.indexOf(document.activeElement as HTMLElement)
  actions[(now + step + actions.length) % actions.length].focus()
}

/** The arrow over a picture: a menu beside it, or a sheet at the bottom of a phone. */
export function ImageActionMenu({ image, onOpen, className }: ImageActionMenuProps) {
  const pinKey = image.fileId || image.id
  const [open, setOpen] = React.useState(false)
  const [onPhone, setOnPhone] = React.useState(false)
  const [panel, setPanel] = React.useState<MenuPanel>("root")
  const [pinned, setPinned] = React.useState(() => isImagePinned(image.chatId, pinKey))
  // An action takes the person somewhere (the composer, a dialog): the focus stays there.
  const acted = React.useRef(false)

  React.useEffect(() => {
    const readPin = () => setPinned(isImagePinned(image.chatId, pinKey))
    readPin()
    window.addEventListener(PINNED_IMAGES_EVENT, readPin)
    return () => window.removeEventListener(PINNED_IMAGES_EVENT, readPin)
  }, [image.chatId, pinKey])

  const changeOpen = (next: boolean) => {
    if (next) {
      setOnPhone(window.innerWidth < PHONE_MAX_WIDTH)
      setPanel("root")
      acted.current = false
    }
    setOpen(next)
  }
  const act = (action: () => unknown) => () => {
    acted.current = true
    setOpen(false)
    void action()
  }

  const togglePin = () => {
    if (!image.chatId) {
      toast.error("Abre o guarda la conversación para fijar esta imagen.")
      return
    }
    const { id: _id, chatId, ...picture } = image
    const result = togglePinnedImage(chatId as string, { ...picture, id: pinKey })
    setPinned(result.pinned)
    toast.success(result.pinned ? "Imagen fijada en este chat" : "Imagen desfijada")
  }

  const surface = {
    "data-testid": "image-action-menu",
    onKeyDown: moveBetweenActions,
    onEscapeKeyDown: (event: KeyboardEvent) => {
      if (panel === "root") return
      event.preventDefault()
      setPanel("root")
    },
    onCloseAutoFocus: (event: Event) => {
      if (acted.current) event.preventDefault()
    },
  }

  const actions = (
    <>
      {panel !== "root" && (
        <button
          type="button"
          onClick={() => setPanel("root")}
          className="mb-1 flex min-h-8 w-full items-center gap-1.5 rounded-lg px-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground max-sm:min-h-11 max-sm:text-sm"
        >
          <ChevronLeft aria-hidden="true" className="h-4 w-4" />
          {PANEL_TITLES[panel]}
        </button>
      )}
      {panel === "root" && (
        <div role="menu" aria-label="Acciones para esta imagen">
          <MenuAction icon={Reply} label="Responder a esta imagen" onSelect={act(() => dispatchImageReply(image))} />
          <MenuAction icon={Paintbrush} label="Editar algo en concreto" onSelect={act(() => dispatchImagePrecisionEdit(image))} />
          <MenuAction icon={Film} label="Convertir en video" opensPanel onSelect={() => setPanel("video")} />
          <MenuAction icon={Forward} label="Reenviar" opensPanel onSelect={() => setPanel("forward")} />
          <MenuAction icon={pinned ? PinOff : Pin} label={pinned ? "Desfijar imagen" : "Fijar imagen"} onSelect={act(togglePin)} />
          <div role="separator" className="my-1 border-t" />
          {onOpen && <MenuAction icon={Maximize2} label="Ampliar" onSelect={act(onOpen)} />}
          <MenuAction icon={Download} label="Descargar" onSelect={act(() => downloadPicture(image))} />
        </div>
      )}
      {panel === "video" && (
        <VideoDuration onChoose={(durationSeconds) => act(() => dispatchImageToVideo({ ...image, durationSeconds }))()} />
      )}
      {panel === "forward" && (
        <div role="menu" aria-label={PANEL_TITLES.forward} data-testid="image-action-forward-panel">
          <MenuAction icon={MessageSquarePlus} label="Nuevo chat con esta imagen" onSelect={act(() => dispatchImageForward({ ...image, mode: "new-chat" }))} />
          <MenuAction icon={Send} label="Enviar a otro chat…" onSelect={act(() => dispatchImageForward({ ...image, mode: "pick-chat" }))} />
          <MenuAction icon={Copy} label="Copiar imagen" onSelect={act(() => copyPicture(image))} />
          {typeof navigator.share === "function" && (
            <MenuAction icon={Share2} label="Compartir…" onSelect={act(() => sharePicture(image))} />
          )}
        </div>
      )}
    </>
  )

  return (
    <>
      {pinned && (
        <span
          data-testid="image-pinned-badge"
          title="Imagen fijada"
          className="pointer-events-none absolute left-2 top-2 z-20 inline-flex items-center gap-1 rounded-full bg-black/65 px-2 py-0.5 text-[11px] font-medium text-white backdrop-blur-sm"
        >
          <Pin className="h-3 w-3" />
          <span>Fijada</span>
        </span>
      )}

      <div
        className={cn(
          "absolute right-2 top-2 z-20 transition-opacity duration-150",
          open
            ? "opacity-100"
            : "opacity-100 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/image:opacity-100 focus-within:opacity-100",
          className,
        )}
        onClick={(event) => event.stopPropagation()}
        onPointerDown={(event) => event.stopPropagation()}
      >
        <Popover open={open && !onPhone} onOpenChange={changeOpen}>
          <PopoverTrigger asChild>
            <button
              type="button"
              data-testid="image-action-chevron"
              aria-label="Opciones de imagen"
              aria-haspopup="menu"
              title="Opciones de imagen"
              className="flex h-7 w-7 items-center justify-center rounded-full bg-black/60 text-white ring-1 ring-white/15 backdrop-blur-sm transition-colors hover:bg-black/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
            >
              <ChevronDown className={cn("h-4 w-4 transition-transform duration-150", open && "rotate-180")} />
            </button>
          </PopoverTrigger>
          <PopoverContent
            {...surface}
            aria-label="Opciones de imagen"
            align="end"
            sideOffset={6}
            collisionPadding={12}
            hideWhenDetached
            className="w-60 rounded-xl p-1.5"
          >
            {actions}
          </PopoverContent>
        </Popover>

        <Sheet open={open && onPhone} onOpenChange={changeOpen}>
          <SheetContent
            {...surface}
            side="bottom"
            closeLabel="Cerrar"
            aria-describedby={undefined}
            className="max-h-[85dvh] overflow-y-auto rounded-t-2xl p-2 pb-[max(0.75rem,env(safe-area-inset-bottom))] data-[state=closed]:duration-200 data-[state=open]:duration-300 [&>button:last-child]:right-1.5 [&>button:last-child]:bg-transparent"
          >
            <div className="mb-1 flex items-center gap-3 border-b p-2 pb-3 pr-12">
              <img src={image.url} alt="" className="h-11 w-11 shrink-0 rounded-lg border object-cover" />
              <SheetTitle className="line-clamp-2 min-w-0 text-[15px] leading-snug">{image.prompt?.trim() || image.name || "Imagen"}</SheetTitle>
            </div>
            {actions}
          </SheetContent>
        </Sheet>
      </div>
    </>
  )
}

export interface ComposerImageReplyTarget extends ChatImageActionPayload {
  intent: "edit" | "video"
  videoDurationSeconds?: number
}

export function ImageReplyBanner({
  target,
  onClear,
  onPrecisionEdit,
}: {
  target: ComposerImageReplyTarget
  onClear: () => void
  onPrecisionEdit?: () => void
}) {
  const isVideo = target.intent === "video"
  const durationLabel = isVideo && target.videoDurationSeconds
    ? formatVideoDurationEs(target.videoDurationSeconds)
    : null
  const subtitle = target.prompt?.trim()
    ? target.prompt.trim().slice(0, 96)
    : (target.name || "Imagen seleccionada")

  return (
    <div
      data-testid="composer-image-reply-banner"
      className="mb-2 flex items-center gap-2.5 rounded-xl border border-zinc-200/90 bg-zinc-50/90 px-2.5 py-2 text-left dark:border-zinc-800 dark:bg-zinc-900/75"
    >
      <div className="h-9 w-1 shrink-0 rounded-full bg-zinc-900 dark:bg-zinc-100" aria-hidden="true" />
      <img
        src={target.url}
        alt={target.name || "Imagen referenciada"}
        className="h-10 w-10 shrink-0 rounded-lg border border-zinc-200/80 object-cover dark:border-zinc-700"
      />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5 text-[12px] font-semibold text-zinc-900 dark:text-zinc-100">
          {isVideo ? <Film className="h-3.5 w-3.5 shrink-0" /> : <Reply className="h-3.5 w-3.5 shrink-0" />}
          <span className="truncate">
            {isVideo
              ? `Convertir esta imagen en video${durationLabel ? ` · ${durationLabel}` : ""}`
              : "Respondiendo a esta imagen"}
          </span>
        </div>
        <p className="truncate text-[11.5px] text-zinc-500 dark:text-zinc-400">
          {subtitle}
        </p>
      </div>
      {!isVideo && onPrecisionEdit && (
        <button
          type="button"
          onClick={onPrecisionEdit}
          title="Abrir edición milimétrica con pincel"
          className="inline-flex h-7 shrink-0 items-center gap-1 rounded-full border border-zinc-200 bg-white px-2.5 text-[11px] font-medium text-zinc-700 transition hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-200 dark:hover:bg-zinc-800"
        >
          <Paintbrush className="h-3 w-3" />
          <span className="hidden sm:inline">Pincel</span>
        </button>
      )}
      <button
        type="button"
        onClick={onClear}
        aria-label="Cancelar respuesta a imagen"
        title="Quitar referencia"
        className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-zinc-500 transition hover:bg-zinc-200/70 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  )
}

export function PinnedImagesBar({
  items,
  onReply,
  onUnpin,
}: {
  items: PinnedChatImage[]
  onReply: (item: PinnedChatImage) => void
  onUnpin: (imageId: string) => void
}) {
  if (!items.length) return null
  return (
    <div
      data-testid="pinned-images-bar"
      aria-label="Imágenes fijadas en esta conversación"
      className="mb-2 flex items-center gap-2 overflow-x-auto rounded-xl border border-zinc-200/80 bg-white/80 px-2.5 py-1.5 backdrop-blur-sm dark:border-zinc-800 dark:bg-zinc-950/80"
    >
      <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
        <Pin className="h-3 w-3" />
        <span>Fijadas ({items.length})</span>
      </span>
      <div className="flex items-center gap-1.5">
        {items.map((item) => (
          <div
            key={item.id}
            className="group/pin inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-zinc-200/80 bg-zinc-50/80 p-1 pr-1.5 dark:border-zinc-800 dark:bg-zinc-900"
          >
            <button
              type="button"
              onClick={() => onReply(item)}
              title={`Usar imagen fijada: ${item.name}`}
              className="flex items-center gap-1.5 text-left focus-visible:outline-none"
            >
              <img
                src={item.url}
                alt={item.name}
                className="h-6 w-6 rounded object-cover"
              />
              <span className="max-w-[110px] truncate text-[11.5px] font-medium text-zinc-800 dark:text-zinc-200">
                {item.prompt ? item.prompt.slice(0, 28) : item.name}
              </span>
            </button>
            <button
              type="button"
              onClick={() => onUnpin(item.id)}
              aria-label={`Desfijar ${item.name}`}
              className="inline-flex h-4 w-4 items-center justify-center rounded-full text-zinc-400 transition hover:bg-zinc-200 hover:text-zinc-800 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        ))}
      </div>
    </div>
  )
}

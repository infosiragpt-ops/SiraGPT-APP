"use client"

import * as React from "react"
import { RememberAnswer } from "@/components/chat/remember-answer"
import {
  BrainCircuit,
  Check,
  Copy,
  FilePlus2,
  GitBranch,
  MoreHorizontal,
  Pencil,
  RefreshCw,
  Share2,
  ThumbsDown,
  ThumbsUp,
  Volume2,
  Pause,
} from "lucide-react"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { resolveReplyBadgeLabel } from "@/lib/chat/reply-badge-model"
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { writeText as copyTextSafe } from "@/lib/native/clipboard"
import { cn } from "@/lib/utils"

import { ThinkingIndicator } from "@/components/ui/thinking-indicator"
type FeedbackKind = "liked" | "disliked"
type ActionKind = "copy" | "speak" | "like" | "dislike" | "regenerate" | "share" | "branch" | "remember" | "document" | "review"

export interface MessageActionRailProps {
  /** Message identity — passed straight through to telemetry. */
  messageId: string
  chatId: string
  /** Optional model id. Used for telemetry and (when present) rendered
   *  as a subtle, non-interactive pill at the end of the action rail
   *  so the user can see which model produced this answer. #99 */
  model?: string

  /** Plaintext content used for: copy clipboard payload, TTS source,
   *  and emptiness checks (Copy/Speak hide entirely if empty). */
  content: string

  /** When true the parent message is in an error/empty state — only
   *  Regenerate is offered (everything else hides). */
  hasError?: boolean

  /** 1-based count for regenerated assistant variants. Original
   *  responses keep this at 0 and render no badge. */
  regenerationAttempt?: number

  /** Streaming or any in-flight LLM call disables every action so the
   *  user can't double-click into a race. */
  isStreaming?: boolean
  /** ISO timestamp of the message; renders a quiet relative «hace N min»
   *  after the buttons when present. */
  createdAt?: string | null

  /** Feature gates — pass `false` to hide a button outright. Defaults
   *  to true for backwards compat with old call sites. */
  canCopy?: boolean
  canVoice?: boolean
  canFeedback?: boolean
  canRegenerate?: boolean
  canShare?: boolean
  /** Branch / fork the conversation from this message. Defaults to true,
   *  but the button only renders when an `onBranch` handler is supplied —
   *  this keeps it opt-in for call sites that don't yet support forking. */
  canBranch?: boolean
  /** Offer explicit review for settled assistant answers. */
  canRemember?: boolean

  /** TTS state owned by the parent (so multiple messages share one
   *  audio context). */
  isSpeaking?: boolean
  isLoadingAudio?: boolean

  /** Persisted feedback. The rail handles single-selection toggling
   *  internally and calls onFeedback when it changes. */
  feedback?: FeedbackKind | null

  /** Action hooks — every one is wired to a real handler in the parent. */
  onCopy?: () => Promise<void> | void
  onSpeak?: () => void
  onFeedback?: (kind: FeedbackKind) => Promise<void> | void
  onRegenerate?: () => void
  reviewDocument?: { label: string; open: () => void }
  onShare?: () => Promise<void> | void
  /** Fork the conversation from this message into a new branch. When
   *  omitted the Branch button is hidden entirely. */
  onBranch?: () => Promise<void> | void
  remember?: { owner: string; label: string }
  createDocument?: { label: string; open: (content: string) => void }

  /** Telemetry hook — fires after every action with timing + outcome.
   *  Defaults to console.log so dev sees it; wire to a real
   *  posthog/segment/internal endpoint in production. */
  onTelemetry?: (event: {
    clicked_action: ActionKind
    message_id: string
    chat_id: string
    model?: string
    latency_ms: number
    success: boolean
    error_code?: string
  }) => void
}

const DEFAULT_TELEMETRY: NonNullable<MessageActionRailProps["onTelemetry"]> = (e) => {
  if (typeof window !== "undefined" && process.env.NODE_ENV !== "production") {
    // eslint-disable-next-line no-console
    console.log("[message_action]", e)
  }
}

/**
 * Animated three-bar equalizer shown inside the Speak button while audio
 * is playing — a clearer, more futuristic "now reading" affordance than a
 * static mute glyph. Pure CSS, GPU-friendly (transform/scaleY only), and
 * respects `prefers-reduced-motion` via the keyframes injected by the rail.
 */
function SpeakingEqualizer() {
  return (
    <span aria-hidden="true" className="flex h-4 w-4 items-end justify-center gap-[2px]">
      {[0, 1, 2].map((i) => (
        <span
          key={i}
          className="w-[2.5px] origin-bottom rounded-full bg-current motion-safe:animate-[rail-eq_900ms_ease-in-out_infinite]"
          style={{ height: "70%", animationDelay: `${i * 150}ms` }}
        />
      ))}
    </span>
  )
}

/** «hace 5 min» / «hace 2 h» / «hace 3 d» — Spanish, coarse on purpose. */
export function formatRelativeTimeEs(iso?: string | null, now: number = Date.now()): string | null {
  if (!iso) return null
  const then = new Date(iso).getTime()
  if (!Number.isFinite(then)) return null
  const diffSec = Math.max(0, Math.round((now - then) / 1000))
  if (diffSec < 60) return "ahora"
  const min = Math.floor(diffSec / 60)
  if (min < 60) return `hace ${min} min`
  const hours = Math.floor(min / 60)
  if (hours < 24) return `hace ${hours} h`
  const days = Math.floor(hours / 24)
  return `hace ${days} d`
}

// Shared sizing keeps the primary actions and overflow control aligned.
// Touch targets remain generous while desktop controls stay compact.
const ACTION_BUTTON_CLASS_NAME = cn(
  "relative inline-flex h-11 w-11 shrink-0 cursor-pointer touch-manipulation items-center justify-center rounded-lg sm:h-8 sm:w-8 [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:w-11",
  "text-muted-foreground transition-colors duration-150 motion-reduce:transition-none",
  "hover:bg-muted hover:text-foreground active:bg-muted/80",
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
  "disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-muted-foreground",
)

function RailButton({
  label,
  icon,
  onClick,
  disabled,
  pressed,
  loading,
  pulse,
  glow,
}: {
  label: string
  icon: React.ReactNode
  onClick?: () => void
  disabled?: boolean
  /** Persistent "active" state (e.g. Liked, Speaking). */
  pressed?: boolean
  loading?: boolean
  /** Subtle attention pulse for one-shot success feedback. */
  pulse?: "success" | "error" | null
  /** Accent halo for live/streaming-style states (e.g. Speaking). */
  glow?: "accent" | null
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          title={label}
          aria-pressed={pressed}
          aria-busy={loading || undefined}
          disabled={disabled || loading}
          onClick={onClick}
          className={cn(
            ACTION_BUTTON_CLASS_NAME,
            pressed && "bg-muted text-foreground",
            glow === "accent" && "text-sky-500 dark:text-sky-400",
            pulse === "success" && "text-emerald-500 dark:text-emerald-400",
            pulse === "error" && "text-red-500 dark:text-red-400",
          )}
        >
          {/* Soft animated halo behind the icon while a state is "live". */}
          {glow === "accent" && (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 rounded-md bg-sky-400/10 motion-safe:animate-[rail-halo_1800ms_ease-in-out_infinite]"
            />
          )}
          <span className="relative inline-flex items-center justify-center">
            {loading ? <ThinkingIndicator size="sm" /> : icon}
          </span>
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={6} className="text-[11.5px] font-medium">
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

export function MessageActionRail({
  messageId,
  chatId,
  model,
  content,
  hasError = false,
  regenerationAttempt = 0,
  isStreaming = false,
  createdAt = null,
  canCopy = true,
  canVoice = true,
  canFeedback = true,
  canRegenerate = true,
  canShare = true,
  canBranch = true,
  isSpeaking = false,
  isLoadingAudio = false,
  feedback = null,
  onCopy,
  onSpeak,
  onFeedback,
  onRegenerate,
  reviewDocument,
  onShare,
  onBranch,
  remember,
  createDocument,
  canRemember = true,
  onTelemetry = DEFAULT_TELEMETRY,
}: MessageActionRailProps) {
  // ── Local UI state ───────────────────────────────────────────────
  const [copyPulse, setCopyPulse] = React.useState<"success" | "error" | null>(null)
  const [sharePulse, setSharePulse] = React.useState<"success" | "error" | null>(null)
  const [isCopying, setIsCopying] = React.useState(false)
  const [isSharing, setIsSharing] = React.useState(false)
  const [isBranching, setIsBranching] = React.useState(false)
  const [review, setReview] = React.useState<{
    owner: string; messageId: string; chatId: string; content: string
  } | null>(null)
  const openingReview = React.useRef<typeof review>(null)
  const actionsTrigger = React.useRef<HTMLButtonElement>(null)
  const [isSubmittingFeedback, setIsSubmittingFeedback] = React.useState<FeedbackKind | null>(null)
  const [localFeedback, setLocalFeedback] = React.useState<FeedbackKind | null>(feedback)

  // Sync external feedback changes (e.g. parent loaded persisted state).
  React.useEffect(() => { setLocalFeedback(feedback) }, [feedback])

  // ── Contextual visibility ────────────────────────────────────────
  const trimmed = (content || "").trim()
  const hasText = trimmed.length > 0
  // Action rail is hidden in its entirety while the model is still
  // producing a response. Copy / Speak / Feedback / Share are
  // meaningless against a half-streamed bubble (and the fenced
  // `agent-task-state` block that drives the thinking indicator
  // counts as text for the trim check, which is why every action
  // used to leak through during streaming). Regenerate was already
  // hidden; the other four now match.
  const isLive = isStreaming
  const showCopy = canCopy && hasText && !hasError && !isLive
  const showSpeak = canVoice && !!onSpeak && hasText && !hasError && !isLive
  const showFeedback = canFeedback && hasText && !hasError && !isLive
  const showReview = !!reviewDocument && !isLive
  const showRegenerate = !reviewDocument && canRegenerate && !isLive && (hasText || hasError)
  const showShare = canShare && hasText && !hasError && !isLive
  // Branching is opt-in: the button only appears when the parent actually
  // wired an `onBranch` handler (forking the conversation tree).
  const showBranch = canBranch && !!onBranch && hasText && !hasError && !isLive
  const showDocument = !!createDocument && hasText && !hasError && !isLive
  const showRemember = canRemember && !!remember?.owner && hasText && !hasError && !isLive
  const reviewing = showRemember && review && review.owner === remember?.owner &&
    review.chatId === chatId && review.messageId === messageId && review.content === content
  React.useEffect(() => {
    if (review && !reviewing) setReview(null)
  }, [review, reviewing])
  const regenerationBadge = Number.isFinite(regenerationAttempt) && regenerationAttempt > 0
    ? (regenerationAttempt > 99 ? "99+" : String(Math.floor(regenerationAttempt)))
    : null

  // #99 — prettify model id for the trailing pill (kept inline so we
  // don't ship another import for ~10 lines of mapping).
  const prettyModel = React.useMemo(
    () => (typeof model === "string" && model.trim() ? model.trim() : resolveReplyBadgeLabel({ model })),
    [model],
  )
  const showModelBadge = !isLive && !hasError && hasText && !!prettyModel
  const relativeTime = React.useMemo(
    () => (!isLive && hasText ? formatRelativeTimeEs(createdAt) : null),
    [createdAt, isLive, hasText],
  )
  const absoluteTime = React.useMemo(() => {
    if (!createdAt) return null
    const date = new Date(createdAt)
    return Number.isNaN(date.getTime()) ? null : date.toLocaleString("es")
  }, [createdAt])

  // Nothing to render? Don't render the container either — keeps the
  // bubble visually clean for messages that genuinely have no actions.
  if (!showCopy && !showSpeak && !showFeedback && !showRegenerate && !showReview && !showShare && !showBranch && !showRemember && !showDocument && !showModelBadge) {
    return null
  }

  // ── Action wrappers — each instruments telemetry + handles loading
  //    + emits visual pulse on success/error. ─────────────────────────
  const fire = async <T,>(
    kind: ActionKind,
    fn: () => Promise<T> | T,
    pulseSetter?: (v: "success" | "error" | null) => void,
  ): Promise<T | undefined> => {
    const t0 = performance.now()
    try {
      const result = await fn()
      onTelemetry({
        clicked_action: kind,
        message_id: messageId,
        chat_id: chatId,
        model,
        latency_ms: Math.round(performance.now() - t0),
        success: true,
      })
      if (pulseSetter) {
        pulseSetter("success")
        window.setTimeout(() => pulseSetter(null), 1500)
      }
      return result
    } catch (err: any) {
      onTelemetry({
        clicked_action: kind,
        message_id: messageId,
        chat_id: chatId,
        model,
        latency_ms: Math.round(performance.now() - t0),
        success: false,
        error_code: kind === "remember" ? "memory_save_failed" : err?.code || err?.message || "unknown",
      })
      if (pulseSetter) {
        pulseSetter("error")
        window.setTimeout(() => pulseSetter(null), 2000)
      }
      throw err
    }
  }

  const handleCopy = async () => {
    setIsCopying(true)
    try {
      await fire("copy", async () => {
        if (onCopy) {
          await onCopy()
        } else {
          const result = await copyTextSafe(trimmed)
          if (!result.ok) throw new Error(result.error || "clipboard_unavailable")
        }
      }, setCopyPulse)
    } catch { /* pulse already handled */ }
    finally { setIsCopying(false) }
  }

  const handleFeedbackClick = async (kind: FeedbackKind) => {
    if (isSubmittingFeedback) return
    // Allow toggling off by pressing the same button twice.
    const next: FeedbackKind | null = localFeedback === kind ? null : kind
    setIsSubmittingFeedback(kind)
    const previous = localFeedback
    setLocalFeedback(next) // optimistic
    try {
      if (onFeedback && next) {
        await fire("like" as ActionKind, () => onFeedback(next))
      } else if (onFeedback && previous) {
        // Untoggle = no API call; we just revert local state. The parent
        // can re-sync via the `feedback` prop on next mount if needed.
      }
    } catch {
      setLocalFeedback(previous) // rollback
    } finally {
      setIsSubmittingFeedback(null)
    }
  }

  const handleShareClick = async () => {
    if (isSharing || !onShare) return
    setIsSharing(true)
    try {
      await fire("share", () => onShare(), setSharePulse)
    } catch { /* pulse already handled */ }
    finally { setIsSharing(false) }
  }

  const handleRegenerateClick = () => {
    if (!onRegenerate) return
    fire("regenerate", () => onRegenerate()).catch(() => {})
  }

  const handleBranchClick = async () => {
    if (isBranching || !onBranch) return
    setIsBranching(true)
    try {
      await fire("branch", () => onBranch())
    } catch { /* telemetry already recorded */ }
    finally { setIsBranching(false) }
  }

  const handleSpeakClick = () => {
    if (!onSpeak) return
    fire("speak", () => onSpeak()).catch(() => {})
  }

  // While streaming: non-regenerate actions remain disabled so the user can't
  // trigger races against the in-flight generation.
  const allDisabled = isStreaming

  return (
    <TooltipProvider delayDuration={250} skipDelayDuration={0}>
      <div
        role="toolbar"
        aria-label="Acciones del mensaje"
        // Borderless rail with a clear breath below the answer (the icons
        // used to sit glued to the last line). -ml-1 aligns the first
        // icon's optical center with the text edge above.
        className={cn(
          "mt-3 -ml-1 inline-flex max-w-full flex-wrap items-center gap-x-2 gap-y-1",
        )}
      >
        <div className="inline-flex shrink-0 items-center gap-0 sm:gap-1 [@media(pointer:coarse)]:gap-0">
          {showCopy && (
            <RailButton
              label="Copiar"
              disabled={allDisabled}
              loading={isCopying}
              pulse={copyPulse}
              onClick={handleCopy}
              icon={copyPulse === "success" ? <Check className="h-[18px] w-[18px]" strokeWidth={1.75} /> : <Copy className="h-[18px] w-[18px]" strokeWidth={1.75} />}
            />
          )}
          {showSpeak && (
            <RailButton
              label={isLoadingAudio ? "Preparando lectura" : isSpeaking ? "Pausar lectura" : "Leer en voz alta"}
              disabled={allDisabled}
              loading={isLoadingAudio}
              pressed={isSpeaking}
              onClick={handleSpeakClick}
              icon={isSpeaking
                ? <Pause className="h-[18px] w-[18px]" strokeWidth={1.75} />
                : <Volume2 className="h-[18px] w-[18px]" strokeWidth={1.75} />}
            />
          )}
          {showFeedback && (
            <>
              <RailButton
                label={localFeedback === "liked" ? "Quitar me gusta" : "Me gusta"}
                disabled={allDisabled}
                loading={isSubmittingFeedback === "liked"}
                pressed={localFeedback === "liked"}
                onClick={() => handleFeedbackClick("liked")}
                icon={<ThumbsUp className="h-[18px] w-[18px]" strokeWidth={localFeedback === "liked" ? 2.5 : 1.75} />}
              />
              <RailButton
                label={localFeedback === "disliked" ? "Quitar valoración negativa" : "No me gusta"}
                disabled={allDisabled}
                loading={isSubmittingFeedback === "disliked"}
                pressed={localFeedback === "disliked"}
                onClick={() => handleFeedbackClick("disliked")}
                icon={<ThumbsDown className="h-[18px] w-[18px]" strokeWidth={localFeedback === "disliked" ? 2.5 : 1.75} />}
              />
            </>
          )}
          {showReview && (
            <RailButton
              label={reviewDocument.label}
              disabled={allDisabled}
              onClick={() => { void fire("review", reviewDocument.open).catch(() => {}) }}
              icon={<Pencil className="h-[18px] w-[18px]" strokeWidth={1.75} />}
            />
          )}
          {showRegenerate && (
            <RailButton
              label={regenerationBadge ? `Reintentar respuesta · versión ${regenerationBadge}` : "Reintentar respuesta"}
              disabled={allDisabled}
              onClick={handleRegenerateClick}
              icon={
                <span className="relative inline-flex h-[18px] w-[18px] items-center justify-center">
                  <RefreshCw className="h-[18px] w-[18px]" strokeWidth={1.75} />
                  {regenerationBadge && (
                    <span
                      aria-hidden="true"
                      className={cn(
                        "absolute -right-2 -top-2 inline-flex min-w-[13px] h-[13px] items-center justify-center rounded-full px-[3px]",
                        "bg-foreground text-background text-[8px] font-semibold leading-none tabular-nums",
                        "shadow-[0_1px_2px_rgba(0,0,0,0.14)]",
                      )}
                    >
                      {regenerationBadge}
                    </span>
                  )}
                </span>
              }
            />
          )}
          {(showShare || showBranch || showRemember || showDocument) && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  ref={actionsTrigger}
                  aria-label="Más acciones"
                  title="Más acciones"
                  disabled={allDisabled}
                  className={ACTION_BUTTON_CLASS_NAME}
                >
                  <MoreHorizontal className="h-[18px] w-[18px]" strokeWidth={1.75} />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="min-w-[12rem]" onCloseAutoFocus={event => {
                // Let the menu release the page before the dialog takes focus.
                // A quick Escape must never leave the chat unclickable.
                const next = openingReview.current
                openingReview.current = null
                if (next) {
                  event.preventDefault()
                  setReview(next)
                }
              }}>
                {showDocument && (
                  <DropdownMenuItem
                    disabled={allDisabled}
                    data-testid="answer-create-document"
                    onSelect={() => { void fire("document", () => createDocument.open(content)).catch(() => {}) }}
                    className="gap-2.5"
                  >
                    <FilePlus2 className="h-4 w-4" />
                    {createDocument.label}
                  </DropdownMenuItem>
                )}
                {showShare && (
                  <DropdownMenuItem
                    disabled={allDisabled || isSharing}
                    onClick={handleShareClick}
                    className="gap-2.5"
                    aria-label="Copiar enlace al mensaje"
                    title="Copiar enlace al mensaje"
                  >
                    {sharePulse === "success" ? <Check className="h-4 w-4" /> : <Share2 className="h-4 w-4" />}
                    Copiar enlace al mensaje
                  </DropdownMenuItem>
                )}
                {showBranch && (
                  <DropdownMenuItem
                    disabled={allDisabled || isBranching}
                    onClick={handleBranchClick}
                    className="gap-2.5"
                    aria-label="Bifurcar conversación"
                    title="Bifurcar conversación"
                  >
                    <GitBranch className="h-4 w-4" />
                    Bifurcar conversación
                  </DropdownMenuItem>
                )}
                {showRemember && remember && (
                  <DropdownMenuItem
                    disabled={allDisabled}
                    onSelect={() => {
                      openingReview.current = { owner: remember.owner, chatId, messageId, content }
                    }}
                    className="gap-2.5"
                    aria-haspopup="dialog"
                  >
                    <BrainCircuit aria-hidden className="h-4 w-4" />
                    {remember.label}
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
        {showModelBadge && (
          // #99 — Modelo respondedor. Pill no interactiva, color muy
          // suave para no competir con las acciones. Tooltip muestra
          // el id crudo por si el usuario lo necesita para reportar
          // un bug. ml-1 separa del último icono; aria-label da el
          // texto completo a lectores de pantalla.
          <Tooltip>
            <TooltipTrigger asChild>
              <span
                aria-label={`Respuesta generada por ${prettyModel}`}
                className={cn(
                  "ml-1.5 inline-flex h-7 items-center px-1",
                  "text-[11px] text-muted-foreground/70",
                  "select-none cursor-default tabular-nums",
                )}
              >
                {prettyModel}
              </span>
            </TooltipTrigger>
            <TooltipContent side="bottom" sideOffset={6} className="text-[11.5px] font-medium">
              {prettyModel}
            </TooltipContent>
          </Tooltip>
        )}
        {relativeTime && (
          <time
            dateTime={createdAt || undefined}
            title={absoluteTime || undefined}
            className="ml-1.5 select-none text-[11px] tabular-nums text-muted-foreground/60"
          >
            {relativeTime}
          </time>
        )}
      </div>
      {reviewing && review && (
        <RememberAnswer
          content={review.content}
          owner={review.owner}
          dismiss={() => setReview(null)}
          returnFocus={() => actionsTrigger.current?.focus({ preventScroll: true })}
          track={save => fire("remember", save)}
        />
      )}
    </TooltipProvider>
  )
}

export default MessageActionRail

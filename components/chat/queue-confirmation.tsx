import { useEffect, useRef, useState } from "react"
import { useTranslations } from "next-intl"
import { Loader2 } from "lucide-react"
import { isUnboundComposerQueueChatId, type PersistedComposerQueueItem } from "@/lib/chat/composer-queue"
import { checkQueueDelivery, type Delivery } from "@/lib/chat/queue-confirmation"

type Props = {
  item: PersistedComposerQueueItem
  busy: boolean
  onConfirmed: (delivery: Delivery, signal: AbortSignal) => Promise<boolean>
}

export function QueueConfirmation({ item, busy, onConfirmed }: Props) {
  const t = useTranslations("composer")
  const [status, setStatus] = useState<"ready" | "checking" | "missing">("ready")
  const active = useRef<AbortController | null>(null)
  useEffect(() => () => active.current?.abort(), [])

  async function check() {
    if (busy || active.current) return
    const controller = new AbortController()
    active.current = controller
    setStatus("checking")
    try {
      const delivery = await checkQueueDelivery(item, controller.signal)
      if (!controller.signal.aborted && delivery && await onConfirmed(delivery, controller.signal)) return
    } catch { /* Keep the item and allow another read. */ }
    finally { if (active.current === controller) active.current = null }
    if (!controller.signal.aborted) setStatus("missing")
  }

  return (
    <div className="mx-auto mb-1 max-w-lg px-3 text-center text-xs text-muted-foreground" data-testid="queue-unconfirmed">
      <span role="status">{t(status === "missing" ? "queueStillPending" : "queueUnconfirmed")}</span>{" "}
      {item.launch !== null && !isUnboundComposerQueueChatId(item.chatId) && (
        <button type="button" disabled={busy || status === "checking"} onClick={check}
          className="inline-flex min-h-9 items-center gap-1.5 rounded px-1 font-medium text-foreground underline underline-offset-4 hover:no-underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60 sm:min-h-7">
          {status === "checking" && <Loader2 className="size-3.5 motion-safe:animate-spin" aria-hidden />}
          {t(status === "checking" ? "queueChecking" : "queueCheck")}
        </button>
      )}
    </div>
  )
}

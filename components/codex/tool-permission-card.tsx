"use client"

import React from "react"
import { Check, Loader2, ShieldAlert, X } from "lucide-react"
import { useTranslations } from "next-intl"

type Choice = "allow" | "deny" | "review"

export interface ToolPermissionCardProps {
  toolName: string
  argsPreview?: Record<string, unknown>
  decision?: "allow" | "deny" | "conflict"
  waiting: boolean
  canReview: boolean
  onResolve: (decision: Choice) => Promise<void>
}

// Older receipts can include raw arguments, document text or a full shell
// command. Never render those fields verbatim.
function safeDetail(args?: Record<string, unknown>) {
  if (typeof args?.tool === "string" && /^mcp__[a-z0-9_]+__[\w]+$/.test(args.tool)) return args.tool.slice(0, 160)
  if (typeof args?.path === "string" && /^[\w./ -]{1,180}$/.test(args.path) &&
    !/(?:^|\/)\.|secret|credential|token|passwd|password|private|\.pem\b|\.key\b/i.test(args.path)) return args.path
  if (typeof args?.command === "string" && /^(?:git (?:status|diff|log)|(?:npm|yarn|pnpm) (?:run )?(?:build|test|lint|typecheck))$/.test(args.command)) return args.command
  return null
}

export function ToolPermissionCard({ toolName, argsPreview, decision, waiting, canReview, onResolve }: ToolPermissionCardProps) {
  const t = useTranslations("codex.permission")
  const [busy, setBusy] = React.useState<Choice | null>(null)
  const [failed, setFailed] = React.useState(false)
  const pending = React.useRef(false)
  const trigger = React.useRef<HTMLButtonElement | null>(null)
  const detail = safeDetail(argsPreview)
  const title = React.useId()
  const error = React.useId()

  React.useEffect(() => {
    if (failed && !busy) trigger.current?.focus()
  }, [failed, busy])

  const resolve = async (next: Choice, button: HTMLButtonElement) => {
    if (!waiting || pending.current) return
    pending.current = true
    trigger.current = button
    setBusy(next)
    setFailed(false)
    try { await onResolve(next) }
    catch { setFailed(true) }
    finally { pending.current = false; setBusy(null) }
  }

  const action = (choice: Choice) => (
    <button type="button" disabled={busy !== null} aria-describedby={failed ? error : undefined}
      onClick={e => void resolve(choice, e.currentTarget)}
      className={`inline-flex min-h-10 items-center gap-1.5 rounded-md px-3 text-xs font-medium disabled:opacity-50 ${choice === "allow" ? "bg-amber-400 text-black" : "border border-white/20 text-zinc-100"}`}>
      {busy === choice && <Loader2 aria-hidden className="h-4 w-4 animate-spin" />}
      {t(choice)}
    </button>
  )

  return (
    <section aria-labelledby={title} aria-busy={busy !== null} className="my-2 rounded-xl border border-amber-500/30 bg-amber-500/[0.07] p-3">
      <h3 id={title} className="flex items-center gap-2 text-sm font-semibold text-amber-200">
        <ShieldAlert aria-hidden className="h-4 w-4" />{t("title")}
      </h3>
      <p className="mt-1 break-words text-sm text-zinc-200">{t("execute", {name: toolName})}</p>
      {detail && <code className="break-all text-xs text-zinc-300">{detail}</code>}
      <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-zinc-200" role="status">
        {decision ? (<>
          {decision === "conflict" ? t("conflict") : waiting ? t("unconfirmed") :
            decision === "allow" ? <><Check aria-hidden className="h-4 w-4 text-emerald-400" />{t("allowed")}</> :
              <><X aria-hidden className="h-4 w-4" />{t("denied")}</>}
          {waiting && canReview && action("review")}
        </>) : waiting && <>{action("deny")}{action("allow")}</>}
      </div>
      {failed && <p role="alert" id={error} className="mt-2 text-sm text-red-200">{t("error")}</p>}
    </section>
  )
}

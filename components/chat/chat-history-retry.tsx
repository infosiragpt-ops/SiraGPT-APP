"use client"

import { useTranslations } from "next-intl"

export function ChatHistoryRetry({ onRetry }: { onRetry: () => void }) {
  const t = useTranslations("chatSearch")
  return (
    <div className="flex min-w-0 flex-col items-start gap-2 px-2 py-3">
      <p role="status" className="text-xs leading-5 text-muted-foreground">{t("historyReadFailed")}</p>
      <button type="button" onClick={onRetry}
        className="max-w-full rounded-lg border border-border bg-background px-3 py-2 text-left text-xs font-medium leading-5 text-foreground hover:bg-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2">
        {t("retryHistory")}
      </button>
    </div>
  )
}

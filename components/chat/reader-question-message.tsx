"use client"

import { useTranslations } from "next-intl"
import { parseReadingQuestion } from "@/lib/chat/reader-excerpts"

export function ReaderQuestionMessage({ content }: { content: string }) {
  const t = useTranslations("readerExcerpts")
  const request = parseReadingQuestion(content)
  return <div className="chat-user-bubble-inner" data-testid="reader-question-message">
    <p>{request?.question ?? content}</p>
    {request && <details className="mt-2 text-[13px] leading-relaxed">
      <summary className="cursor-pointer text-muted-foreground">
        {t("summary")} · {t("selected", { count: request.excerpts.length })}
      </summary>
      <div className="mt-1 max-h-72 overflow-auto overscroll-contain" tabIndex={0}>
        {request.excerpts.map(item => <div key={item.id} className="mt-2 rounded-lg bg-black/5 p-3 dark:bg-white/5">
          <div className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
            <b>[{item.id}]</b> <bdi dir="ltr">{item.domain}</bdi> · {t("passage", { number: item.passage })} · {t(item.partial ? "partial" : "full")}
          </div>
          <p className="mt-1 whitespace-pre-wrap [overflow-wrap:anywhere]" dir="auto">{item.text}</p>
        </div>)}
      </div>
    </details>}
  </div>
}

"use client"

import * as React from "react"
import { useTranslations } from "next-intl"

import { useSettings } from "@/lib/settings-context"
import { writingCorrector } from "@/lib/writing/live-corrector"

const nothing = () => null
const written = (language: string) => (/^es/i.test(language) ? "es" : /^en/i.test(language) ? "en" : undefined)

type Props = {
  box: React.RefObject<HTMLTextAreaElement | null>
  /** What was said here: its names and terms are never slips. */
  conversation: () => readonly string[]
  children?: React.ReactNode
}

/**
 * Says what the automatic corrector changed, in the place of `children` (the
 * line under the message box), and undoes it. The corrector works while this
 * is on the page and the person has it on in Ajustes.
 */
export function WritingNotice({ box, conversation, children = null }: Props) {
  const t = useTranslations("chat")
  const { settings: { autocorrect, interfaceLanguage } } = useSettings()
  React.useEffect(() => {
    writingCorrector.configure({ enabled: autocorrect, language: written(navigator.language) ?? written(interfaceLanguage), conversation })
    if (box.current && document.activeElement === box.current) writingCorrector.prepare(box.current)
    return () => writingCorrector.configure({ enabled: false, conversation: () => [] })
  }, [autocorrect, box, conversation, interfaceLanguage])
  const notice = React.useSyncExternalStore(writingCorrector.subscribe, writingCorrector.current, nothing)
  if (!notice) return children
  return (
    <span role="status" data-testid="writing-notice" className="text-foreground/80">
      {t("corrected", notice)}
      {" · "}
      <button
        type="button"
        className="font-medium text-foreground underline underline-offset-2"
        // The keyboard of a phone stays open.
        onPointerDown={(event) => event.preventDefault()}
        onClick={() => { if (box.current) { writingCorrector.undo(box.current); box.current.focus() } }}
      >
        {t("undoCorrection")}
      </button>
    </span>
  )
}

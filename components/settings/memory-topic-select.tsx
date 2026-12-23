"use client"

import { useTranslations } from "next-intl"

const CATEGORIES = ["personal", "preference", "work", "project", "people", "decision", "tool", "instruction", "knowledge"] as const
type Topic = typeof CATEGORIES[number]
export const isTopic = (category: string): category is Topic => CATEGORIES.some(name => name === category)

export function TopicSelect({ value, onChange, disabled }: {
  value: string
  onChange: (value: string) => void
  disabled: boolean
}) {
  const t = useTranslations("memorySettings")
  return (
    <select aria-label={t("category")} value={value} onChange={event => onChange(event.target.value)}
      disabled={disabled} className="h-10 w-full rounded-md border border-input bg-background px-2 text-base disabled:opacity-50 sm:w-44 sm:text-sm">
      {CATEGORIES.map(key => <option key={key} value={key}>{t(key)}</option>)}
    </select>
  )
}

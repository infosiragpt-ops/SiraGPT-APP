"use client"

import { useTranslations } from "next-intl"
import { toast } from "sonner"
import { DocumentProblem } from "@/lib/documents/model"
import { isVersionProblem, type VersionProblem } from "@/lib/documents/version-error"

const labels = {
  versionInvalid: "errorVersionInvalid",
  versionUnavailable: "errorVersionUnavailable",
  artifactLimit: "errorArtifactLimit",
} as const

export function VersionNotice({ problem }: { problem: VersionProblem }) {
  const t = useTranslations("studio")
  return <>{t(labels[problem])}</>
}

export function notifyDownloadFailure(error: unknown, fallback = "No se pudo descargar el documento") {
  if (error instanceof DOMException && error.name === "AbortError") return
  toast.error(error instanceof DocumentProblem && isVersionProblem(error.code)
    ? <VersionNotice problem={error.code} /> : fallback)
}

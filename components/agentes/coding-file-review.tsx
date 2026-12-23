"use client"

import { useMemo, useState } from "react"
import { resolveEditorMerge, type EditorMergePlan } from "@/lib/agentes-coding/editor-merge"
import { CodingConflictResolution } from "./coding-conflict-resolution"
import dynamic from "next/dynamic"
import { useTranslations } from "next-intl"

const CodingMonacoDiff = dynamic(() => import("@/components/agentes/coding-monaco-diff"), { ssr: false })

export type FileComparison = {
  path: string
  revision: string
  project: string
  plan: EditorMergePlan | null
}

export function CodingFileReview({ comparison, draft, language, onStage, onBack }: {
  comparison: FileComparison
  draft: string
  language: string
  onStage: (text: string) => void
  onBack: () => void
}) {
  const t = useTranslations("editorReview")
  const [unified, setUnified] = useState(() => typeof window !== "undefined" && window.innerWidth < 1100)
  const [resolve, setResolve] = useState(false)
  const { project, path, plan } = comparison
  const suggestion = useMemo(() => plan && resolveEditorMerge(plan, []), [plan])
  const conflicts = plan?.conflicts.length ?? 0
  if (resolve && plan && conflicts > 0) {
    return <CodingConflictResolution path={path} plan={plan} onStage={onStage} onBack={() => setResolve(false)} />
  }
  const combined = suggestion !== null
  const secondary = "rounded-lg border border-border px-2.5 py-1.5 text-xs hover:bg-muted focus-visible:ring-2 focus-visible:ring-blue-500"
  return (
    <div className="code-review flex min-h-0 flex-1 flex-col" data-testid="coding-file-review">
      <div className="flex flex-wrap items-center gap-2 border-b border-border bg-muted/40 px-3 py-2">
        <div className="min-w-0 flex-1 text-xs">
          <h3 className="truncate font-medium" title={path}>{path}</h3>
          <p className="mt-1 text-muted-foreground">{combined ? t("combined") : t("manual")}</p>
        </div>
        <button type="button" className={secondary} onClick={() => setUnified(value => !value)}>
          {unified ? t("side") : t("unified")}
        </button>
      </div>
      <div className="min-h-0 flex-1">
        <CodingMonacoDiff original={project} modified={suggestion ?? draft}
          language={language} path={path} sideBySide={!unified} />
      </div>
      <div className="max-h-[44%] shrink-0 overflow-auto border-t border-border px-3 py-2 text-xs">
        <p role="status" className="mb-2 leading-relaxed text-muted-foreground">
          {combined
            ? t("aligned")
            : t("warning")}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          {conflicts > 0 && <button type="button" className="rounded-lg bg-primary px-3 py-1.5 font-medium text-primary-foreground hover:bg-primary/90"
            onClick={() => setResolve(true)}>{t("blocks", { n: conflicts })}</button>}
          <button type="button" className={conflicts ? secondary : "rounded-lg bg-primary px-3 py-1.5 font-medium text-primary-foreground hover:bg-primary/90"}
            onClick={() => onStage(suggestion ?? draft)}>
            {combined ? t("combine") : t("keepDraft")}
          </button>
          <button type="button" className={secondary} onClick={() => {
            if (window.confirm(t("replace"))) onStage(project)
          }}>{t("useProject")}</button>
          <button type="button" className={secondary} onClick={onBack}>{t("leave")}</button>
        </div>
      </div>
    </div>
  )
}

"use client"

import * as React from "react"
import styles from "./research-artifact-builder.module.css"
import { ChevronDown, ChevronUp, FileDown, FileText, Plus, Presentation, Trash2 } from "lucide-react"

import { ResearchActions } from "@/lib/chat/research-actions"
import {
  DEFAULT_RESEARCH_DOCX_OUTLINE, DEFAULT_RESEARCH_PPTX_OUTLINE,
  dispatchResearchArtifact, fitResearchOutline, researchArtifactContentSlides, researchArtifactIssue,
  type ResearchArtifactFormat, type ResearchArtifactRequest,
} from "@/lib/research-artifacts"
import type { ResearchResultSource } from "@/lib/research-results"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"

export type ArtifactSelection = {
  query: string
  scope?: string
  sources: ResearchResultSource[]
  suggested: boolean
}

export function ResearchArtifactBuilder({ selection, close }: { selection: ArtifactSelection; close: () => void }) {
  const actions = React.useContext(ResearchActions)
  const { query, sources, suggested, scope } = selection
  const [title, setTitle] = React.useState(() => {
    const label = query.trim() ? "Síntesis científica · " + query.trim() : "Síntesis científica"
    return label.length > 120 ? label.slice(0, 119).replace(/[\uD800-\uDBFF]$/, "") + "…" : label
  })
  const [format, setFormat] = React.useState<ResearchArtifactFormat>("docx")
  const [total, setTotal] = React.useState("8")
  const [word, changeWord] = React.useState([...DEFAULT_RESEARCH_DOCX_OUTLINE])
  const [deck, changeDeck] = React.useState([...DEFAULT_RESEARCH_PPTX_OUTLINE])
  const slides = format === "pptx"
  const count = Number(total)
  const contentCount = researchArtifactContentSlides(count, true)
  const outline = slides ? deck.slice(0, contentCount) : word
  const update = slides ? changeDeck : changeWord
  const request: ResearchArtifactRequest = {
    query, sources, title: title.trim(), format, slideCount: slides ? count : undefined,
    outline: outline.map(item => item.trim()),
  }
  const issue = researchArtifactIssue(request)
  const sameScope = actions?.scope === scope
  React.useEffect(() => { if (!sameScope) close() }, [close, sameScope])

  function resize(value: string) {
    setTotal(value)
    const size = Number(value)
    if (!Number.isInteger(size) || size < 2 || size > 40) return
    const needed = researchArtifactContentSlides(size)
    // Shrinking a deck only hides headings. Restore those same edits if the
    // user grows it again or switches formats before approving.
    changeDeck(previous => {
      if (previous.length >= needed) return previous
      const existing = new Set(previous.map(item => item.trim().toLocaleLowerCase("es")))
      const extras = fitResearchOutline(previous, needed)
        .filter(item => !existing.has(item.toLocaleLowerCase("es")))
      return [...previous, ...extras.slice(0, needed - previous.length)]
    })
  }

  function move(index: number, direction: -1 | 1) {
    const to = index + direction
    if (to < 0 || to >= outline.length) return
    update(previous => {
      const next = [...previous]
      next[index] = previous[to]
      next[to] = previous[index]
      return next
    })
  }

  function approve() {
    if (issue || !sameScope) return
    if (actions) {
      if (!actions.create(request)) return
    } else dispatchResearchArtifact(request)
    close()
  }

  if (!sameScope) return null
  return (
    <Dialog open onOpenChange={open => { if (!open) close() }}>
      <DialogContent className={styles.dialog + " overflow-hidden"}>
        <DialogHeader className="shrink-0 pr-6 text-left">
          <DialogTitle>Crear desde la evidencia</DialogTitle>
          <DialogDescription>
            {sources.length} {sources.length === 1 ? "estudio" : "estudios"} {suggested ? "de los primeros resultados" : "de tu selección"}.
            {" "}Revisa las fuentes y el orden antes de crear el archivo.
          </DialogDescription>
        </DialogHeader>
        <div className={styles.body + " space-y-4"}>
          <details className="rounded-xl border border-border px-3 py-2 text-sm">
            <summary className="cursor-pointer font-medium">Ver fuentes incluidas</summary>
            <ol className="mt-2 list-decimal space-y-2 pl-5 text-xs leading-5 text-muted-foreground">
              {sources.map((source, index) => <li className="[overflow-wrap:anywhere]" key={index}>
                {source.title || "Sin título"}{source.year ? " · " + source.year : ""}
                {source.integrityStatus && !["clear", "unknown"].includes(source.integrityStatus)
                  ? <strong className="ml-1 text-amber-700 dark:text-amber-400">{source.integrityStatus}</strong> : null}
              </li>)}
            </ol>
          </details>
          <div className={styles.format + " grid grid-cols-2 gap-2"} role="group" aria-label="Formato del archivo">
            <Button type="button" aria-pressed={!slides} variant={!slides ? "default" : "outline"} onClick={() => setFormat("docx")}>
              <FileText className="size-4" />Word
            </Button>
            <Button type="button" aria-pressed={slides} variant={slides ? "default" : "outline"} onClick={() => setFormat("pptx")}>
              <Presentation className="size-4" />PowerPoint
            </Button>
          </div>
          <label className="block space-y-1.5 text-sm font-medium">Título
            <Input value={title} maxLength={160} onChange={event => setTitle(event.target.value)} />
          </label>
          {slides && (
            <div className="space-y-1.5 text-sm">
              <label className="flex flex-wrap items-center justify-between gap-2 font-medium">Diapositivas totales
                <Input type="number" className="w-20" min={2} max={40} step={1} value={total} onChange={event => resize(event.target.value)} />
              </label>
              {Number.isInteger(count) && count >= 2 && count <= 40 &&
                <p className="text-xs text-muted-foreground">
                  {contentCount} de contenido, más portada{count >= 5 ? ", agenda" : ""}{count >= 7 ? " y fuentes" : ""}.
                </p>}
            </div>
          )}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-medium">Esquema</span>
              {!slides && <Button type="button" variant="outline" size="sm" disabled={word.length >= 40} onClick={() => changeWord(current => [...current, "Sección " + (current.length + 1)])}>
                <Plus className="size-4" />Añadir
              </Button>}
            </div>
            {outline.map((item, index) => (
              <div key={index} className={styles.row}>
                <span className="w-6 text-center text-xs font-semibold text-muted-foreground">{index + 1}</span>
                <Input value={item} maxLength={120}
                  onChange={event => {
                    const value = event.target.value
                    update(current => current.map((prior, i) => i === index ? value : prior))
                  }} aria-label={"Sección " + (index + 1)} />
                <div className={styles.tools}>
                  <Button type="button" variant="ghost" size="icon" disabled={index === 0} onClick={() => move(index, -1)} aria-label={"Subir sección " + (index + 1)}><ChevronUp className="size-4" /></Button>
                  <Button type="button" variant="ghost" size="icon" disabled={index === outline.length - 1} onClick={() => move(index, 1)} aria-label={"Bajar sección " + (index + 1)}><ChevronDown className="size-4" /></Button>
                  {!slides && <Button type="button" variant="ghost" size="icon" disabled={word.length <= 1} onClick={() => changeWord(current => current.filter((_, i) => i !== index))} aria-label={"Eliminar sección " + (index + 1)}><Trash2 className="size-4" /></Button>}
                </div>
              </div>
            ))}
          </div>
        </div>
        {issue && <p role="alert" className="text-sm text-destructive">{issue}</p>}
        <DialogFooter className={styles.actions + " gap-2"}>
          <Button type="button" variant="outline" onClick={close}>Cancelar</Button>
          <Button type="button" onClick={approve} disabled={!!issue}><FileDown className="size-4" />Crear {slides ? "PowerPoint" : "Word"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

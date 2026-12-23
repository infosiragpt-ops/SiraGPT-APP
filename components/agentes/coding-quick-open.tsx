"use client"

import { useEffect, useId, useMemo, useRef, useState } from "react"
import { useTranslations } from "next-intl"
import { Braces, FileCode2, FileText, Search, SearchCode } from "lucide-react"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { matchingPaths } from "@/lib/agentes-coding/quick-open"

export function CodeFileMark({ path }: { path: string }) {
  const extension = path.split(".").pop()?.toLowerCase() || ""
  const Icon = ["json", "css", "scss", "less"].includes(extension) ? Braces :
    ["txt", "md", "mdx", "rst"].includes(extension) ? FileText : FileCode2
  return <Icon aria-hidden className="code-file-icon" data-ext={extension} />
}

export function CodingQuickOpen({ files, incomplete, busy, onOpen, onDismiss, onSearch }: {
  files: readonly { path: string }[]
  incomplete?: boolean
  busy: boolean
  onOpen: (path: string) => void
  onDismiss: () => void
  onSearch?: (query: string) => void
}) {
  const t = useTranslations("projectSearch")
  const [query, setQuery] = useState("")
  const [chosen, setChosen] = useState<string | null>(null)
  const listId = useId()
  const input = useRef<HTMLInputElement>(null)
  const { count, paths } = useMemo(() => matchingPaths(files, query), [files, query])
  // A background tree refresh may reorder results. Never substitute the
  // new occupant of the row the user chose when navigating by keyboard.
  const active = chosen === null ? 0 : paths.indexOf(chosen)
  const activeId = paths[active] ? listId + "-" + active : undefined

  useEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView?.({ block: "nearest" })
  }, [activeId])

  function choose(path?: string) {
    if (busy || !path || !paths.includes(path)) return
    onDismiss()
    onOpen(path)
  }

  return <Dialog open onOpenChange={value => { if (!value) onDismiss() }}>
    <DialogContent className="code-quick-open" data-testid="coding-quick-open"
      onOpenAutoFocus={event => { event.preventDefault(); input.current?.focus() }}>
      <div className="code-text-title">
        <DialogTitle>Abrir archivo</DialogTitle>
        {onSearch && <button type="button" className="code-open-contents" title={t("button") + " (Ctrl / ⌘ + Shift + F)"}
          data-testid="coding-search-trigger" onClick={() => onSearch(query)}><SearchCode size={16} />{t("button")}</button>}
      </div>
      <DialogDescription className="sr-only">Filtra por nombre o ruta. Usa las flechas y pulsa Intro para abrir.</DialogDescription>
      <div className="code-path-search">
        <Search size={18} aria-hidden />
        <input ref={input} role="combobox" aria-autocomplete="list" aria-label="Buscar en los archivos del proyecto"
          aria-expanded aria-controls={listId} aria-activedescendant={activeId}
          autoComplete="off" autoCorrect="off" spellCheck={false} maxLength={160} autoCapitalize="off"
          placeholder="Nombre o ruta del archivo" value={query}
          onChange={e => { setQuery(e.currentTarget.value); setChosen(null) }}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing) return
            if (e.key === "Enter") {
              e.preventDefault()
              if (!e.repeat) choose(paths[active])
            } else if (paths.length && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
              e.preventDefault()
              const delta = e.key === "ArrowDown" ? 1 : -1
              setChosen(paths[active < 0 ? 0 : (paths.length + active + delta) % paths.length])
            }
          }} />
        <span role="status">{count > paths.length ? paths.length + " de " + count : count}</span>
      </div>
      <ul id={listId} role="listbox" aria-label="Archivos del proyecto">
        {paths.map((path, i) => <li key={path} id={listId + "-" + i} role="option"
          aria-selected={active === i} aria-disabled={busy} onClick={() => choose(path)}
          onMouseDown={e => e.preventDefault()} title={path}>
          <CodeFileMark path={path} />
          <span dir="ltr">{path}</span>
        </li>)}
      </ul>
      {incomplete && <p role="status">La búsqueda abarca solo los archivos recibidos.</p>}
      {!count && !incomplete && <p role="status">Ningún archivo coincide con la búsqueda.</p>}
      {active < 0 && <p role="status">El archivo seleccionado ya no está en la lista. Elige otro.</p>}
    </DialogContent>
  </Dialog>
}

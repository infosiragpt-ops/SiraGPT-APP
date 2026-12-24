"use client"

import * as React from "react"
import { Check, Eye, Folder, Lock, Shield, ShieldAlert, type LucideIcon } from "lucide-react"
import { useAuth } from "@/lib/auth-context-integrated"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import {
  type ComposerPermissionId,
  readComposerPermission,
  subscribeComposerSession,
  writeComposerPermission,
} from "@/lib/chat/composer-session"
import { cn } from "@/lib/utils"

const LEVELS: Array<{
  id: ComposerPermissionId
  label: string
  description: string
  icon: LucideIcon
}> = [
  {
    id: "default",
    label: "Default",
    description: "Seguir la política configurada del agente.",
    icon: Shield,
  },
  {
    id: "read",
    label: "Solo lectura",
    description: "Responde en el chat sin ejecutar herramientas ni editar archivos.",
    icon: Eye,
  },
  {
    id: "protected",
    label: "Protegido",
    description: "Pide tu aprobación para escribir. Bloquea las ediciones directas sin revisión.",
    icon: Lock,
  },
  {
    id: "workspace",
    label: "Workspace",
    description: "Limita el trabajo del agente a los recursos de este espacio.",
    icon: Folder,
  },
  {
    id: "full",
    label: "Acceso completo",
    description: "Autoriza más acciones en esta pestaña. Se mantienen los controles del servidor.",
    icon: ShieldAlert,
  },
]

export function ComposerPermissionMenu() {
  const [open, setOpen] = React.useState(false)
  const { user } = useAuth()
  const owner = user?.id
  const level = React.useSyncExternalStore(subscribeComposerSession,
    () => readComposerPermission(owner), () => "default" as const)
  React.useEffect(() => { setOpen(false) }, [owner])

  const select = React.useCallback((id: ComposerPermissionId) => {
    writeComposerPermission(id, owner)
    setOpen(false)
  }, [owner])

  // Atajos 1-5: el número visible a la derecha de cada fila la selecciona.
  React.useEffect(() => {
    if (!open) return
    function onKey(e: KeyboardEvent) {
      const index = ["1", "2", "3", "4", "5"].indexOf(e.key)
      if (index < 0 || index >= LEVELS.length) return
      e.preventDefault()
      select(LEVELS[index].id)
    }
    window.addEventListener("keydown", onKey, true)
    return () => window.removeEventListener("keydown", onKey, true)
  }, [open, select])

  const active = LEVELS.find((row) => row.id === level) || LEVELS[0]
  const Icon = active.icon

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-testid="composer-permission-chip"
          data-level={active.id}
          aria-label={`Permisos: ${active.label}`}
          title={active.label}
          className={cn("composer-permission-chip", `is-${active.id}`)}
        >
          <Icon className="h-3.5 w-3.5 shrink-0" strokeWidth={2} aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent
        forceMount
        hidden={!open}
        align="start"
        side="top"
        sideOffset={8}
        className="composer-permission-menu w-[min(calc(100vw-1.5rem),22rem)] p-2"
      >
        <p id="composer-permission-kicker" className="composer-permission-menu-kicker">Permisos</p>
        <ul aria-labelledby="composer-permission-kicker" className="flex flex-col gap-0.5">
          {LEVELS.map((row, index) => {
            const RowIcon = row.icon
            const selected = row.id === level
            return (
              <li key={row.id}>
                <button
                  type="button"
                  data-testid="composer-permission-option"
                  data-permission-level={row.id}
                  aria-pressed={selected}
                  aria-keyshortcuts={String(index + 1)}
                  className={cn("composer-permission-row", selected && "is-selected")}
                  onClick={() => {
                    select(row.id)
                  }}
                >
                  <RowIcon className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={1.8} aria-hidden />
                  <span className="min-w-0 flex-1 text-left">
                    <span className="block text-[13px] font-medium text-foreground">{row.label}</span>
                    <span className="mt-0.5 block text-[12px] leading-snug text-muted-foreground">
                      {row.description}
                    </span>
                  </span>
                  <span className="flex w-8 shrink-0 items-center justify-end gap-1 text-[11px] text-muted-foreground">
                    {selected ? <Check className="h-3.5 w-3.5 text-foreground" strokeWidth={2.2} aria-hidden /> : null}
                    <span aria-hidden>{index + 1}</span>
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
      </PopoverContent>
    </Popover>
  )
}

"use client"

import * as React from "react"
import {
  Check,
  ChevronDown,
  Cloud,
  Code2,
  Folder,
  FolderGit2,
  MessageSquareMore,
  X,
} from "lucide-react"

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { useAuth } from "@/lib/auth-context-integrated"
import {
  type ComposerPermissionId,
  readComposerPermission,
  subscribeComposerSession,
  writeComposerPermission,
} from "@/lib/chat/composer-session"
import { useCloudCodingProjects } from "@/hooks/use-chat-coding-workspace"
import { cn } from "@/lib/utils"

const PERMISSION_LABELS: Record<ComposerPermissionId, { short: string; badge: string; desc: string }> = {
  default: {
    short: "Pedir permiso",
    badge: "Pedir permiso",
    desc: "Sigue la política segura del agente.",
  },
  read: {
    short: "Solo lectura",
    badge: "Solo lectura",
    desc: "Responde sin editar archivos ni ejecutar comandos.",
  },
  protected: {
    short: "Protegido",
    badge: "Protegido",
    desc: "Pide confirmación antes de escribir en el repositorio.",
  },
  workspace: {
    short: "Workspace",
    badge: "Workspace",
    desc: "Actúa únicamente dentro de este proyecto.",
  },
  full: {
    short: "Omitir permisos",
    badge: "Omitir permisos",
    desc: "Autoriza ediciones y comandos en el sandbox de esta sesión.",
  },
}

const PERMISSION_ORDER: ComposerPermissionId[] = ["default", "protected", "workspace", "read", "full"]

export interface CodingControlBarProps {
  activeProjectName?: string | null
  modelLabel?: string | null
  effortLabel?: string | null
  onSelectProjectChat?: (chatId: string) => void
  onOpenRepoPrompt: () => void
  onFocusModelPicker?: () => void
  waitingProjectName?: string | null
}

export function CodingControlBar({
  activeProjectName,
  modelLabel,
  effortLabel,
  onSelectProjectChat,
  onOpenRepoPrompt,
  onFocusModelPicker,
  waitingProjectName,
}: CodingControlBarProps) {
  const { user } = useAuth()
  const owner = user?.id
  const permission = React.useSyncExternalStore(
    subscribeComposerSession,
    () => readComposerPermission(owner),
    () => "default" as const,
  )

  const [repoOpen, setRepoOpen] = React.useState(false)
  const [envOpen, setEnvOpen] = React.useState(false)
  const [permOpen, setPermOpen] = React.useState(false)
  const projects = useCloudCodingProjects(owner)

  const permMeta = PERMISSION_LABELS[permission] || PERMISSION_LABELS.default
  const isBypass = permission === "full"

  return (
    <div className="coding-control-bar-wrap" data-testid="coding-control-bar">
      <div className="coding-control-bar">
        {/* Left: Workspace / Repo + Environment */}
        <div className="coding-control-group">
          <Popover open={repoOpen} onOpenChange={setRepoOpen}>
            <PopoverTrigger asChild>
              <button
                type="button"
                data-testid="coding-repo-trigger"
                className="coding-control-btn"
              >
                <Folder className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span className="max-w-[13rem] truncate">
                  {activeProjectName || "Seleccionar proyecto"}
                </span>
                <ChevronDown className="h-3 w-3 shrink-0 opacity-60" aria-hidden="true" />
              </button>
            </PopoverTrigger>
            <PopoverContent align="start" sideOffset={6} className="w-72 rounded-xl p-1.5">
              <p className="px-2 py-1 text-[11px] font-medium text-muted-foreground">
                Repositorios y proyectos
              </p>
              {projects.length > 0 ? (
                <div className="max-h-52 space-y-0.5 overflow-y-auto">
                  {projects.map((project) => (
                    <button
                      key={project.id}
                      type="button"
                      onClick={() => {
                        setRepoOpen(false)
                        if (project.chatId && onSelectProjectChat) {
                          onSelectProjectChat(project.chatId)
                        }
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[13px] text-foreground transition-colors hover:bg-muted"
                    >
                      <Code2 className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                      <span className="min-w-0 flex-1 truncate">{project.name}</span>
                      {activeProjectName === project.name && (
                        <Check className="h-3.5 w-3.5 shrink-0 text-foreground" aria-hidden="true" />
                      )}
                    </button>
                  ))}
                </div>
              ) : (
                <p className="px-2 py-1.5 text-[12px] text-muted-foreground">
                  Sin proyectos vinculados todavía.
                </p>
              )}
              <div className="my-1 h-px bg-border/60" />
              <button
                type="button"
                onClick={() => {
                  setRepoOpen(false)
                  onOpenRepoPrompt()
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[13px] font-medium text-foreground transition-colors hover:bg-muted"
              >
                <FolderGit2 className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span>Abrir o clonar repositorio…</span>
              </button>
            </PopoverContent>
          </Popover>

          <Popover open={envOpen} onOpenChange={setEnvOpen}>
            <PopoverTrigger asChild>
              <button
                type="button"
                data-testid="coding-runtime-trigger"
                className="coding-control-btn"
              >
                <Cloud className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span>Nube</span>
                <ChevronDown className="h-3 w-3 shrink-0 opacity-60" aria-hidden="true" />
              </button>
            </PopoverTrigger>
            <PopoverContent align="start" sideOffset={6} className="w-64 rounded-xl p-1.5">
              <p className="px-2 py-1 text-[11px] font-medium text-muted-foreground">
                Entorno de ejecución
              </p>
              <button
                type="button"
                onClick={() => setEnvOpen(false)}
                className="flex w-full items-start gap-2 rounded-lg bg-muted/60 px-2.5 py-2 text-left"
              >
                <Cloud className="mt-0.5 h-4 w-4 shrink-0 text-foreground" aria-hidden="true" />
                <span className="min-w-0 flex-1">
                  <span className="block text-[13px] font-medium text-foreground">Nube · Sandbox SiraGPT</span>
                  <span className="block text-[11.5px] leading-snug text-muted-foreground">
                    Ejecuta código, pruebas y vista previa en un entorno aislado.
                  </span>
                </span>
                <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-foreground" aria-hidden="true" />
              </button>
            </PopoverContent>
          </Popover>
        </div>

        {/* Right: Model/Effort summary + Permission Mode Pill */}
        <div className="coding-control-group">
          {modelLabel && (
            <button
              type="button"
              onClick={onFocusModelPicker}
              className="coding-control-btn"
              title="Cambiar modelo y nivel de esfuerzo"
            >
              <span className="max-w-[11rem] truncate font-medium text-foreground/90">
                {modelLabel}
              </span>
              {effortLabel && (
                <span className="text-muted-foreground">{effortLabel}</span>
              )}
              <ChevronDown className="h-3 w-3 shrink-0 opacity-60" aria-hidden="true" />
            </button>
          )}

          <div className="inline-flex items-center">
            <Popover open={permOpen} onOpenChange={setPermOpen}>
              <PopoverTrigger asChild>
                <button
                  type="button"
                  data-testid="coding-permission-pill"
                  data-level={permission}
                  className={cn(
                    "coding-permission-pill",
                    isBypass && "is-bypass",
                  )}
                >
                  <span>{permMeta.badge}</span>
                  {!isBypass && <ChevronDown className="h-3 w-3 shrink-0 opacity-60" aria-hidden="true" />}
                </button>
              </PopoverTrigger>
              <PopoverContent align="end" sideOffset={6} className="w-72 rounded-xl p-1.5">
                <p className="px-2 py-1 text-[11px] font-medium text-muted-foreground">
                  Permisos de sesión
                </p>
                {PERMISSION_ORDER.map((id) => {
                  const row = PERMISSION_LABELS[id]
                  const selected = id === permission
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => {
                        writeComposerPermission(id, owner)
                        setPermOpen(false)
                      }}
                      className={cn(
                        "flex w-full items-start gap-2 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-muted",
                        selected && "bg-muted/70",
                      )}
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block text-[13px] font-medium text-foreground">{row.short}</span>
                        <span className="block text-[11.5px] leading-snug text-muted-foreground">{row.desc}</span>
                      </span>
                      {selected && <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-foreground" aria-hidden="true" />}
                    </button>
                  )
                })}
              </PopoverContent>
            </Popover>
            {isBypass && (
              <button
                type="button"
                aria-label="Restablecer permisos"
                title="Restablecer a Pedir permiso"
                onClick={() => writeComposerPermission("default", owner)}
                className="coding-permission-clear"
              >
                <X className="h-3 w-3" aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
      </div>

      {waitingProjectName && (
        <div className="coding-waiting-status" data-testid="coding-waiting-status">
          <MessageSquareMore className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span className="font-medium text-amber-700 dark:text-amber-400">En espera</span>
          <span className="truncate text-muted-foreground">{waitingProjectName}</span>
        </div>
      )}
    </div>
  )
}

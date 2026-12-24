"use client"

import * as React from "react"
import { Check, ChevronDown, Code2, Folder, FolderGit2 } from "lucide-react"

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { useAuth } from "@/lib/auth-context-integrated"
import { useCloudCodingProjects } from "@/hooks/use-chat-coding-workspace"

export interface CodingControlBarProps {
  activeProjectName?: string | null
  onSelectProjectChat?: (chatId: string) => void
  onOpenRepoPrompt: () => void
}

/** The project of a Coding session. Model and permissions already have their
    control in the composer above, and every session runs in the cloud. */
export function CodingControlBar({ activeProjectName, onSelectProjectChat, onOpenRepoPrompt }: CodingControlBarProps) {
  const { user } = useAuth()
  const [repoOpen, setRepoOpen] = React.useState(false)
  const projects = useCloudCodingProjects(user?.id)

  return (
    <div className="coding-control-bar" data-testid="coding-control-bar">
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
    </div>
  )
}

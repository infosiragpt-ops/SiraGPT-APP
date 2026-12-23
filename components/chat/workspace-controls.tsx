"use client"

import { useRef } from "react"
import dynamic from "next/dynamic"
import { useTranslations } from "next-intl"
import {
  AppWindow, Brain, ClipboardList, Code2, FilePlus2, FileText,
  GitBranch, Globe, ListChecks, MessageCircle, Paperclip, FileCode2, Sheet, Presentation,
} from "lucide-react"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuTrigger, DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu"
import { BUILTIN_COMPOSER_SKILLS } from "@/lib/chat/use-composer-skills"
import type { ChatSkillSummary } from "@/lib/api"
import type { WorkspaceMode } from "@/lib/chat/use-workspace-mode"
import { SiraMark } from "@/components/brand"
import { SiraWave } from "./sira-wave"
import "./workspace.css"

const MemorySettings = dynamic(() => import("@/components/settings/MemorySettingsCard"), { ssr: false })

export function WorkspaceModes({ mode, onSelect }: {
  mode: WorkspaceMode
  onSelect: (value: WorkspaceMode) => void
}) {
  const t = useTranslations("composer")
  return (
    <>
      <span className="workspace-mobile-brand" aria-hidden>
        <SiraMark size={22} />SiraGPT
      </span>
      <div className="workspace-switch" role="group" aria-label={t("workspace")}>
        <button type="button" data-testid="workspace-chat" aria-pressed={mode === "chat"} onClick={() => onSelect("chat")}>
          <MessageCircle aria-hidden />{t("agentChat")}
        </button>
        <button type="button" data-testid="workspace-coding" aria-pressed={mode === "coding"} onClick={() => onSelect("coding")}>
          <Code2 aria-hidden />Coding
        </button>
      </div>
    </>
  )
}

export function WorkspaceMemory({ open, onOpenChange }: { open: boolean; onOpenChange: (value: boolean) => void }) {
  const t = useTranslations("composer")
  return (
    <>
      <button type="button" aria-label={t("memoryLabel")} title={t("memoryLabel")} data-testid="workspace-memory"
        aria-haspopup="dialog" className="workspace-icon" onClick={() => onOpenChange(true)}>
        <Brain aria-hidden />
      </button>
      {open && (
        <Dialog open onOpenChange={onOpenChange}>
          <DialogContent className="workspace-memory max-h-[86dvh] max-w-2xl overflow-y-auto p-0" aria-describedby={undefined}>
            <DialogTitle className="sr-only">{t("memoryLabel")}</DialogTitle>
            <MemorySettings />
          </DialogContent>
        </Dialog>
      )}
    </>
  )
}

export function WorkspaceWelcome({ coding }: { coding: boolean }) {
  const t = useTranslations("composer")
  return (
    <div className="workspace-welcome" data-coding={coding ? "true" : undefined}>
      {!coding && <SiraWave coding={false} />}
      <h1>{coding ? t("codingTitle") : t("homeTitle")}</h1>
    </div>
  )
}

const formatIcons = { docx: FileText, pptx: Presentation, xlsx: Sheet, pdf: FileText, csv: Sheet }

type ActionProps = {
  coding: boolean
  onSearch: () => void
  onFormat: (skill: ChatSkillSummary) => void
  onFiles: (files: FileList) => void
  onStudio: (page: "new" | "edit") => void
  onPrompt: (text: string) => void
  onPlan: (text: string) => void
}

export function WorkspaceActions({ coding, onSearch, onFormat, onFiles, onStudio, onPrompt, onPlan }: ActionProps) {
  const docs = useTranslations("studio")
  const t = useTranslations("composer")
  const filePicker = useRef<HTMLInputElement>(null)
  const focusMoved = useRef(false)
  return (
    <div className="workspace-actions" data-testid="workspace-actions" data-coding={coding ? "true" : undefined}>
      {coding ? (
        <>
          <button type="button" onClick={() => onPrompt(t("buildPrompt"))}><AppWindow />{t("buildApp")}</button>
          <button type="button" onClick={() => onPrompt(t("repoPrompt"))}><GitBranch />{t("openRepository")}</button>
          <button type="button" onClick={() => onPrompt(t("reviewPrompt") + "\n")}><FileCode2 />{t("reviewCode")}</button>
        </>
      ) : (
        <>
          <button type="button" data-testid="workspace-search" onClick={onSearch}><Globe />{t("searchAction")}</button>
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <button type="button" data-testid="workspace-create"><FilePlus2 />{t("createDocument")}</button>
            </DropdownMenuTrigger>
            <DropdownMenuContent portalLabel={t("createDocument")} className="w-64 p-1.5" align="center" sideOffset={8}
              onCloseAutoFocus={event => {
                // Preserve editor focus after selecting a format. A dismissal
                // with Escape must still restore the original trigger.
                if (focusMoved.current) event.preventDefault()
                focusMoved.current = false
              }}>
              <DropdownMenuItem className="gap-3 py-2.5" data-testid="studio-create" onSelect={() => {
                focusMoved.current = true
                onStudio("new")
              }}>
                <FilePlus2 className="size-4" />{docs("newFile")}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <p aria-hidden="true" className="px-2 pb-1 pt-1 text-xs text-muted-foreground">{docs("withAgent")}</p>
              <DropdownMenuGroup aria-label={docs("withAgent")}>
                {BUILTIN_COMPOSER_SKILLS.map(skill => {
                  const Icon = formatIcons[skill.name as keyof typeof formatIcons] || ClipboardList
                  return (
                    <DropdownMenuItem className="gap-3 py-2.5" key={skill.name} onSelect={() => {
                      focusMoved.current = true
                      onFormat(skill)
                    }}>
                      <Icon className="size-4" /><span>{skill.title}</span>
                      <span className="ml-auto text-xs text-muted-foreground">.{skill.name}</span>
                    </DropdownMenuItem>
                  )
                })}
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <button type="button" data-testid="workspace-edit"><Paperclip />{t("editFile")}</button>
            </DropdownMenuTrigger>
            <DropdownMenuContent portalLabel={t("editFile")} className="w-60 p-1.5" align="center" sideOffset={8}>
              <DropdownMenuItem className="gap-3 py-2.5" data-testid="studio-edit" onSelect={() => onStudio("edit")}>
                <FileText className="size-4" />{docs("editCopy")}
              </DropdownMenuItem>
              <DropdownMenuItem className="gap-3 py-2.5" onSelect={() => filePicker.current?.click()}>
                <Paperclip className="size-4" />{docs("attachOriginal")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <input type="file" hidden multiple ref={filePicker} aria-label={t("editFile")} onChange={event => {
            if (event.currentTarget.files?.length) onFiles(event.currentTarget.files)
            event.currentTarget.value = ""
          }} />
        </>
      )}
      <button type="button" data-testid="workspace-plan" onClick={() => onPlan(t("planPrompt"))}>
        <ListChecks />{t("planAction")}
      </button>
    </div>
  )
}

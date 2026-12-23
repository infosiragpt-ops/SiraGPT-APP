"use client"

import * as React from "react"
import { useLocale, useTranslations } from "next-intl"
import {
  ArrowDown, ArrowUp, ArrowUpRight, Boxes, BriefcaseBusiness, Building2, Check, ChevronDown,
  Clipboard, Code2, FileCode2, FolderArchive, Globe2, Plus, RefreshCw, ShieldCheck, Square, Users,
} from "lucide-react"
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog"
import { PensandoBars } from "@/components/pensando-bars"
import { useAuth } from "@/lib/auth-context-integrated"
import type { AgentMode, AgentTurn } from "@/lib/enterprise-agent-stream"
import { useAgentProject } from "./use-agent-project"

const profiles = [
  { id: "enterprise-builder", label: "business", icon: Building2, writes: true },
  { id: "crm-builder", label: "sales", icon: BriefcaseBusiness, writes: true },
  { id: "erp-builder", label: "supply", icon: Boxes, writes: true },
  { id: "hr-builder", label: "team", icon: Users, writes: true },
  { id: "builder", label: "apps", icon: Code2, writes: true },
  { id: "code-reviewer", label: "reviewer", icon: ShieldCheck, writes: false },
  { id: "researcher", label: "explore", icon: Globe2, writes: false },
] as const

type Profile = typeof profiles[number]
type Project = ReturnType<typeof useAgentProject>
const subtle = "inline-flex min-h-10 shrink-0 items-center justify-center gap-2 rounded-xl px-3 text-sm font-medium text-zinc-300 transition hover:bg-white/[0.07] hover:text-white focus-visible:outline-sky-300 disabled:pointer-events-none disabled:opacity-45"

export function AgentsList() {
  const { user } = useAuth()
  return user ? <ProjectPane key={user.id} userId={user.id} /> : null
}

function ProjectPane({ userId }: { userId: string }) {
  const t = useTranslations("enterpriseAgents")
  const project = useAgentProject(userId)
  const [profile, setProfile] = React.useState<Profile>(profiles[0])
  const [mode, setMode] = React.useState<AgentMode>("auto")
  const [prompt, setPrompt] = React.useState("")
  const [away, setAway] = React.useState(false)
  const editor = React.useRef<HTMLTextAreaElement>(null)
  const scroller = React.useRef<HTMLDivElement>(null)
  const following = React.useRef(true)
  const running = project.activity === "run"
  const busy = Boolean(project.activity)
  const started = Boolean(project.task)
  const available = !busy && !project.needsRefresh && Boolean(prompt.trim())
  const modes = profile.writes ? ["auto", "plan", "build"] as const : ["auto", "plan"] as const

  const toEnd = React.useCallback(() => {
    following.current = true
    setAway(false)
    const pane = scroller.current
    if (pane) pane.scrollTop = pane.scrollHeight
  }, [])

  React.useEffect(() => {
    if (following.current && started) toEnd()
  }, [started, project.progress, project.index, project.state, project.error, toEnd])

  function select(next: Profile) {
    if (busy) return
    setProfile(next)
    if (!next.writes && mode === "build") setMode("auto")
  }

  function reset() {
    project.reset()
    setPrompt("")
    setAway(false)
    following.current = true
    editor.current?.focus()
  }

  async function submit() {
    if (!available) return
    following.current = true
    setAway(false)
    const complete = await project.run({ agent: profile.id, prompt: prompt.trim(), mode })
    if (complete) setPrompt("")
  }

  return (
    <div className="flex min-h-0 w-full min-w-0 bg-[#111214] text-zinc-100">
      <aside aria-label={t("profiles")} className="hidden w-64 shrink-0 overflow-y-auto border-r border-white/[0.08] bg-zinc-950/50 p-3 pt-6 md:block xl:w-[290px]">
        <h2 className="mb-3 px-3 text-xs font-medium text-zinc-400">{t("profiles")}</h2>
        <div className="grid gap-1">
          {profiles.map(item => (
            <button
              type="button" key={item.id} aria-pressed={profile.id === item.id} disabled={busy}
              onClick={() => select(item)}
              className={"flex items-start gap-3 rounded-xl px-3 py-3 text-left transition focus-visible:outline-sky-300 disabled:opacity-60 " +
                (profile.id === item.id ? "bg-white/[0.08] text-white ring-1 ring-white/10" : "text-zinc-200 hover:bg-white/[0.04]")}
            >
              <item.icon aria-hidden className={"mt-px h-[18px] w-[18px] shrink-0 " + (profile.id === item.id ? "text-sky-300" : "text-zinc-400")} />
              <span><span className="block text-sm font-medium">{t(item.label)}</span>
                <span className="mt-1 block text-xs leading-5 text-zinc-400">{t(item.label + "About")}</span>
              </span>
            </button>
          ))}
        </div>
      </aside>
      <section className="relative flex min-w-0 flex-1 flex-col">
        <header className="flex min-h-14 shrink-0 items-center justify-between gap-2 border-b border-white/[0.08] px-3 sm:px-6">
          <div className="hidden items-center gap-2.5 md:flex">
            <profile.icon aria-hidden className="h-[18px] w-[18px] text-sky-300" />
            <span className="text-sm font-medium">{t(profile.label)}</span>
          </div>
          <label className="relative flex min-w-0 flex-1 items-center md:hidden">
            <profile.icon aria-hidden className="pointer-events-none absolute left-2 h-4 w-4 text-sky-300" />
            <select data-apps-profile
              aria-label={t("choose")} value={profile.id} disabled={busy}
              onChange={e => select(profiles.find(item => item.id === e.target.value) ?? profiles[0])}
              className="min-h-11 w-full min-w-0 appearance-none truncate rounded-xl bg-[#111214] pl-8 pr-6 text-sm font-medium text-zinc-100"
            >
              {profiles.map(item => <option key={item.id} value={item.id}>{t(item.label)}</option>)}
            </select>
            <ChevronDown aria-hidden className="pointer-events-none absolute right-1 h-4 w-4 text-zinc-400" />
          </label>
          <NewProject disabled={busy || !(started || project.session || prompt.trim())} reset={reset} />
        </header>
        <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
          onScroll={e => {
            const pane = e.currentTarget
            following.current = pane.scrollHeight - pane.scrollTop - pane.clientHeight < 72
            setAway(!following.current)
          }}
        >
          <div className="mx-auto flex min-h-full max-w-3xl flex-col justify-center px-3 py-6 sm:px-7 sm:py-8">
            {started ? <Activity project={project} /> : (
              <div className="mb-6 flex flex-col items-center gap-3 text-center sm:mb-8">
                <div className="mb-1 grid h-14 w-14 place-items-center rounded-2xl border border-sky-200/15 bg-sky-300/[0.07] text-sky-300">
                  <profile.icon aria-hidden className="h-7 w-7" strokeWidth={1.55} />
                </div>
                <h1 className="text-balance text-3xl font-medium tracking-tight sm:text-[40px] sm:leading-tight">
                  {t(project.index?.files.length ? "nextTitle" : "title")}
                </h1>
                <p className="text-sm text-zinc-400">{t(profile.label + "About")}</p>
              </div>
            )}
            <ProjectFiles project={project} />
            {project.error && <p className="mb-4 rounded-xl border border-amber-200/10 bg-amber-200/[0.06] px-4 py-3 text-sm leading-6 text-amber-100" role="alert">{t(project.error)}</p>}
            <form onSubmit={e => { e.preventDefault(); void submit() }}>
              <div className="rounded-[22px] border border-white/[0.14] bg-[#1c1d20] p-2.5 shadow-lg transition focus-within:border-sky-300/45">
                <textarea
                  ref={editor} aria-label={t("goal")} placeholder={t("placeholder")} maxLength={24000}
                  value={prompt} onChange={e => setPrompt(e.target.value)} rows={started ? 2 : 3} disabled={busy}
                  onKeyDown={e => {
                    if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) {
                      e.preventDefault()
                      void submit()
                    }
                  }}
                  className="block max-h-60 min-h-16 w-full resize-y bg-transparent px-2.5 py-2 text-base leading-6 text-zinc-100 outline-none placeholder:text-zinc-500 disabled:opacity-55"
                />
                <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
                  <div role="group" aria-label={t("mode")} className="flex max-w-full rounded-xl bg-black/25 p-1">
                    {modes.map(value => (
                      <button key={value} type="button" disabled={busy} aria-pressed={mode === value}
                        onClick={() => setMode(value)}
                        className={"min-h-9 rounded-[9px] px-2 text-xs font-medium transition focus-visible:outline-sky-300 disabled:pointer-events-none sm:px-3 sm:text-sm " +
                          (mode === value ? "bg-white/[0.12] text-white shadow-sm" : "text-zinc-400 hover:text-white")}
                      >{t(value)}</button>
                    ))}
                  </div>
                  {running ? (
                    <button type="button" onClick={project.stop} aria-label={t("stop")}
                      className="ml-auto inline-flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-full bg-zinc-100 px-3 text-sm font-medium text-zinc-900 hover:bg-white sm:px-4">
                      <Square aria-hidden className="h-3 w-3 fill-current" /><span className="hidden sm:inline">{t("stop")}</span>
                    </button>
                  ) : (
                    <button data-apps-submit type="submit" aria-label={t("run")} disabled={!available}
                      className="ml-auto inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-full bg-sky-300 px-3 text-sm font-semibold text-zinc-950 transition hover:bg-sky-200 disabled:bg-white/10 disabled:text-zinc-500 sm:px-4">
                      <span className="hidden sm:inline">{t("run")}</span><ArrowUp aria-hidden strokeWidth={2.25} className="h-5 w-5" />
                    </button>
                  )}
                </div>
              </div>
              <p className="mt-3 text-center text-xs leading-5 text-zinc-400">
                {t(mode === "plan" ? "planHint" : !profile.writes ? "readHint" : mode === "build" ? "buildHint" : "autoHint")}
                {" "}{t("usage")}
              </p>
            </form>
            {!started && (
              <div className="mt-6 grid grid-cols-1 gap-2 sm:grid-cols-2 sm:gap-3" role="group" aria-label={t("startHere")}>
                {(["A", "B"] as const).map(name => (
                  <button key={name} type="button" disabled={busy} onClick={() => {
                    setPrompt(t(profile.label + "Task" + name))
                    editor.current?.focus()
                  }}
                    className="group flex min-w-0 items-center justify-between gap-2 rounded-2xl border border-white/10 bg-white/[0.015] p-4 text-left text-sm font-medium text-zinc-300 transition hover:border-white/20 hover:bg-white/[0.05] focus-visible:outline-sky-300 sm:px-5"
                  >
                    {t(profile.label + name)}
                    <ArrowUpRight aria-hidden className="h-4 w-4 shrink-0 text-zinc-500 group-hover:text-sky-300" />
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
        {away && started && <button type="button" aria-label={t("latest")} onClick={toEnd}
          className="absolute bottom-3 right-4 grid h-10 w-10 place-items-center rounded-full border border-white/15 bg-zinc-800 shadow-lg hover:bg-zinc-700">
          <ArrowDown aria-hidden size={17} />
        </button>}
      </section>
    </div>
  )
}

function NewProject({ disabled, reset }: { disabled: boolean; reset: () => void }) {
  const t = useTranslations("enterpriseAgents")
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <button type="button" disabled={disabled} className={subtle} aria-label={t("newProject")}>
          <Plus aria-hidden size={17} /><span className="hidden sm:inline">{t("newProject")}</span>
        </button>
      </AlertDialogTrigger>
      <AlertDialogContent className="max-w-[min(92vw,28rem)] rounded-2xl border-white/15 bg-zinc-900 text-zinc-100">
        <AlertDialogHeader>
          <AlertDialogTitle>{t("leave")}</AlertDialogTitle>
          <AlertDialogDescription className="text-zinc-300">{t("leaveHint")}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel className="border-white/15 bg-transparent">{t("cancel")}</AlertDialogCancel>
          <AlertDialogAction className="bg-sky-300 text-zinc-950 hover:bg-sky-200" onClick={reset}>{t("startFresh")}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

function ProjectFiles({ project }: { project: Project }) {
  const t = useTranslations("enterpriseAgents")
  const locale = useLocale()
  const { session, index, activity, needsRefresh } = project
  if (!session || (activity === "run" && !index)) return null
  const bytes = index?.size ?? 0
  const size = bytes < 1024 ? String(bytes) + " B"
    : new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(bytes / 1024) + " KiB"
  return (
    <div className="mb-5 rounded-2xl border border-white/10 bg-white/[0.025] p-3 sm:px-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-h-10 items-center gap-2">
          <FolderArchive aria-hidden className="h-5 w-5 text-sky-300" />
          <span className="text-sm font-medium" role="status">
            {activity === "list" ? t("loading") : activity === "zip" ? t("verifying") : t("idle")}
          </span>
        </div>
        <div className="flex max-w-full flex-wrap items-center gap-1">
          <button type="button" disabled={Boolean(activity)} aria-label={t("refresh")} title={t("refresh")}
            className={subtle} onClick={() => void project.refresh()}>
            <RefreshCw aria-hidden size={16} />{needsRefresh && t("refresh")}
          </button>
          {Boolean(index?.files.length) && !needsRefresh && (
            <button type="button" className={subtle + " bg-sky-300/10 text-sky-200 hover:bg-sky-300/15"}
              disabled={Boolean(activity)} onClick={() => void project.download()}>
              <ArrowDown aria-hidden size={16} />{t("download")}
            </button>
          )}
        </div>
      </div>
      {index && !needsRefresh && (
        index.files.length ? (
          <details className="mt-1">
            <summary className="cursor-pointer py-1.5 text-sm text-zinc-200 hover:text-white">
              {t("files", { n: index.files.length })} <span className="text-xs text-zinc-400">· {size}</span>
            </summary>
            <ul className="my-1 max-h-44 space-y-1.5 overflow-auto py-1">
              {index.files.map(file => (
                <li key={file} className="flex items-center gap-2 font-mono text-xs leading-5 text-zinc-300">
                  <FileCode2 aria-hidden size={14} className="shrink-0 text-zinc-500" />
                  <bdi className="break-all">{file}</bdi>
                </li>
              ))}
            </ul>
          </details>
        ) : <p className="text-xs text-zinc-400">{t("files", { n: 0 })}</p>
      )}
      {Boolean(index?.files.length) && <p className="mt-1 text-xs leading-5 text-zinc-400">{t("temporary")}</p>}
    </div>
  )
}

function Activity({ project }: { project: Project }) {
  const t = useTranslations("enterpriseAgents")
  const turns = project.progress?.turns ?? []
  const running = project.state === "running"
  const profile = profiles.find(item => item.id === project.task?.agent)
  const tone = project.state === "complete" ? "text-emerald-300" : running ? "text-sky-200" : "text-amber-200"
  return (
    <section aria-label={t("results")} className="mb-5 space-y-4">
      <div className="ml-auto w-fit max-w-[94%] rounded-[18px] rounded-br-md bg-white/[0.07] px-4 py-3 text-[15px] leading-6 text-zinc-100">
        <div className="max-h-36 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere]">{project.task?.prompt}</div>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        {profile && <span className="font-medium">{t(profile.label)}</span>}
        <span aria-hidden className="text-zinc-500">·</span>
        <span role="status" className={"inline-flex items-center gap-2 " + tone}>
          {running && <PensandoBars size={17} />}{t(project.state)}
        </span>
      </div>
      {turns.map(item => <Turn key={item.turn} value={item} running={running} />)}
    </section>
  )
}

function Turn({ value, running }: { value: AgentTurn; running: boolean }) {
  const t = useTranslations("enterpriseAgents")
  const [copy, setCopy] = React.useState<"copy" | "copied" | "copyError">("copy")
  React.useEffect(() => {
    if (copy === "copy") return
    const timer = window.setTimeout(() => setCopy("copy"), 2200)
    return () => window.clearTimeout(timer)
  }, [copy])
  async function copyAnswer() {
    try { await navigator.clipboard.writeText(value.text); setCopy("copied") }
    catch { setCopy("copyError") }
  }
  return (
    <div className="border-l border-white/15 pl-3 sm:pl-5">
      <h3 className="text-xs font-medium text-zinc-400">{t("turn", { n: value.turn })}</h3>
      {value.text && <div dir="auto" className="mt-2 whitespace-pre-wrap text-[15px] leading-7 text-zinc-100 [overflow-wrap:anywhere]">{value.text}</div>}
      {value.tools.map(tool => (
        <div key={tool.id} className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-white/[0.045] px-3 py-2.5 text-sm">
          <span>{t(tool.name)}</span>
          <span className={tool.ok === false ? "text-amber-200" : "text-zinc-400"}>
            {t(tool.ok === undefined ? running ? "pending" : "incomplete" : tool.ok ? "ok" : "failed")}
          </span>
        </div>
      ))}
      {!running && value.text && !value.tools.length && (
        <button type="button" className={subtle + " mt-2 -ml-2 text-xs"} onClick={() => void copyAnswer()}>
          {copy === "copied" ? <Check aria-hidden size={14} /> : <Clipboard aria-hidden size={14} />}{t(copy)}
        </button>
      )}
    </div>
  )
}

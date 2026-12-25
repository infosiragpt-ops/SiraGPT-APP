import * as React from "react"
import { readFileSync } from "node:fs"
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import ts from "typescript"
import { ImageForwardDialog } from "@/components/chat/ImageForwardDialog"
import { ImageReplyBanner, type ComposerImageReplyTarget } from "@/components/chat/image-action-menu"
import { dispatchImageForward, type ImageForwardEventDetail } from "@/lib/chat/image-actions"
import { agentsHomeHref, conversationIdFromLocation } from "@/lib/agents-home-path"
import { invalidateAuthSession } from "@/lib/authenticated-fetch"
import { createUploadNavigation, useDraftFiles } from "@/hooks/use-composer-uploads"
import { useChatDraft } from "@/hooks/use-chat-draft"
import { useImageForward } from "@/hooks/use-image-forward"

// Mount the real dialog, reply banner and hooks. Exercise the actual host
// bindings and attachment snapshot without loading providers or sending.
const source = readFileSync("components/chat-interface-enhanced.tsx", "utf8")
function between(start: string, end: string) {
  const a = source.indexOf(start)
  const b = source.indexOf(end, a)
  if (a < 0 || b < 0) throw new Error("Missing composer binding " + start)
  return source.slice(a + start.length, b)
}
function compile(code: string) {
  const js = ts.transpileModule(code, {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.None },
  }).outputText
  return (host: Record<string, unknown>) =>
    new Function(...Object.keys(host), js + ";return value")(...Object.values(host))
}
const options = compile("const value = " + between("const imageForward = useImageForward(", "\n  })") + "}")
const clearBanner = compile("const value = () => {" + between("<ImageReplyBanner\n              target={replyImageTarget}\n              onClear={() => {", "\n              }}") + "}")
const repliedPictureFile = compile("const value =" + between("const repliedPictureFile =", "\n} : null;") + "\n} : null")({})
const queuedReplyTarget = compile("const value =" + between("const queuedReplyTarget =", "\n};") + "\n}")({})
const attachments = compile("const replyTarget = queuedSend" + between("const replyTarget = queuedSend", ";") +
  "; const targetVideoDurationSnapshot =" + between("const targetVideoDurationSnapshot =", "// Asked for by name") + "; const value = {filesToSend, imageEditTarget}")

const photo = { id: "picture", fileId: "sun", name: "Sol.png", url: "/synthetic.png", messageId: "msg", chatId: "A" }
const owner = "owner"
const chats = ["A", "B", "C"].map(id => ({ id, title: "Chat " + id, userId: owner, messages: [id] }))
const foreign = { ...chats[0], id: "other", title: "Other account", userId: "peer" }
const call = (mode: ImageForwardEventDetail["mode"], changes = {}) =>
  act(() => dispatchImageForward({ ...photo, mode, ...changes }))

function setup(streaming: string[] = []) {
  localStorage.setItem("currentChatId", "A")
  localStorage.setItem("sira:chat-draft:owner:A", "Texto de origen")
  localStorage.setItem("sira:chat-draft:owner:__new__", "Tema pendiente")
  localStorage.setItem("sira:chat-draft:owner:B", "Texto de destino")
  history.replaceState(null, "", "/agentes/A")
  const navigation = createUploadNavigation(() => null)
  const api = { clearChat: vi.fn(), createNewChat: vi.fn(), addMessage: vi.fn() }
  const resetAllToolsAndConnectors = vi.fn()
  const setUploadedFiles = vi.fn()
  let snapshot: (queued?: object) => any
  let open: (target: string | null) => void
  let complete: () => void
  let switchProfile: () => void
  let busy: () => void
  let answer: () => void
  function Workbench() {
    const [user, setUser] = React.useState({ id: owner })
    const [chat, setChat] = React.useState<typeof chats[number] | null>(chats[0])
    const [reply, setReply] = React.useState<ComposerImageReplyTarget | null>(null)
    const openChat = React.useRef<string | null>(null)
    openChat.current = chat?.id ?? null
    const { uploadedFiles: files, setUploadedFiles: attach } = useDraftFiles(user.id, openChat)
    const textareaRef = React.useRef<HTMLTextAreaElement>(null)
    const consumedUrlChatIdRef = React.useRef<string | null>("A")
    const pendingUrlChatIdRef = React.useRef<string | null>(null)
    const id = chat?.id ?? null
    const draft = useChatDraft(id, user.id)
    const [text, setText] = React.useState("")
    React.useLayoutEffect(() => { setText(draft.loadInitial() ?? "") }, [id, user.id, draft.loadInitial])
    React.useEffect(() => { setReply(null) }, [id, user.id])
    const host = {
      currentChat: chat, currentChatId: id, user, chats: [...chats, foreign], uploadedFiles: files,
      setReplyImageTarget: setReply, replyImageTarget: reply, setTargetVideoDurationSeconds: vi.fn(),
      setIsVideoGenerationActive: vi.fn(), setChatType: vi.fn(), withoutVideo: vi.fn(), textareaRef, pendingUrlChatIdRef, consumedUrlChatIdRef,
      agentsHomeHref, conversationIdFromLocation, getUploadSignal: navigation.signal,
      isUploading: false, resetAllToolsAndConnectors, ...api, clearCurrentChat: api.clearChat,
      setUploadedFiles, activeStreamingChatIds: streaming,
      setCurrentChat: (next: null) => { navigation.cancel(); setChat(next) },
      selectChat: (dest: string, ready: (stillSelected: () => boolean) => void) => {
        open(dest)
        const ticket = navigation.signal(dest)!
        complete = () => ready(() => !ticket.aborted)
      },
    }
    open = (dest: string | null) => {
      navigation.cancel()
      setChat(chats.find(row => row.id === dest) ?? null)
    }
    busy = () => attach([{ id: "other-file" }])
    answer = () => setReply({ fileId: "other", url: "/other.png", name: "Otra.png", intent: "edit" } as ComposerImageReplyTarget)
    switchProfile = () => setUser({ id: "peer" })
    snapshot = (queued?: object) => attachments({ repliedPictureFile, queuedReplyTarget, queuedSend: queued, replyImageTarget: reply, targetVideoDurationSeconds: null, filesToSend: files })
    const control = useImageForward(options(host))
    return <>
      <textarea ref={textareaRef} aria-label="draft" value={text} onChange={e => { setText(e.target.value); draft.save(e.target.value) }} />
      <output data-testid="destination">{id || "new"}</output>
      <ImageForwardDialog {...control} />
      {reply && <ImageReplyBanner target={reply} onClear={clearBanner(host)} />}
    </>
  }
  const { unmount } = render(<Workbench />)
  return {
    open: (id: string) => act(() => open(id)), confirm: () => act(() => complete()),
    switchProfile: () => act(() => switchProfile()), busy: () => act(() => busy()),
    answer: () => act(() => answer()),
    id: () => screen.getByTestId("destination").textContent,
    banner: () => screen.queryByTestId("composer-image-reply-banner"),
    files: (queued?: object) => snapshot(queued), unmount,
    untouched: () => {
      expect(api.clearChat).not.toHaveBeenCalled()
      expect(api.addMessage).not.toHaveBeenCalled()
      expect(api.createNewChat).not.toHaveBeenCalled()
      expect(setUploadedFiles).not.toHaveBeenCalled()
      expect(chats[0].messages).toEqual(["A"])
      expect(localStorage.getItem("sira:chat-draft:owner:A")).toBe("Texto de origen")
    },
  }
}
afterEach(() => { cleanup(); localStorage.clear(); history.replaceState(null, "", "/") })

it.each(["new-chat", "pick-chat"] as const)("stages one removable image without deleting the source via %s", mode => {
  const ui = setup()
  call(mode)
  if (mode === "pick-chat") {
    expect(screen.queryByText("Other account")).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: /Crear un nuevo chat/ }))
  }
  expect(ui.id()).toBe("new")
  expect(location.pathname).toBe("/agentes")
  expect(localStorage.getItem("currentChatId")).toBeNull()
  expect(screen.getByDisplayValue("Tema pendiente")).toBeTruthy()
  expect(ui.banner()).toBeTruthy()
  expect(ui.files().filesToSend.map((file: any) => file.id)).toEqual(["sun"])
  expect(ui.files().imageEditTarget.fileId).toBe("sun")
  // A queued message carries its own reply, never the one now on screen.
  expect(ui.files({ files: [] })).toEqual({ filesToSend: [], imageEditTarget: undefined })
  const waited = ui.files({ files: [{ id: "moon", url: "/moon.png", name: "Luna.png" }], replyTarget: { fileId: "moon", intent: "edit" } })
  expect(waited.imageEditTarget).toMatchObject({ fileId: "moon", replyToImage: true })
  expect(waited.filesToSend.map((file: any) => file.id)).toEqual(["moon"])
  fireEvent.click(screen.getByRole("button", { name: "Cancelar respuesta a imagen" }))
  expect(ui.banner()).toBeNull()
  expect(ui.files()).toEqual({ filesToSend: [], imageEditTarget: undefined })
  ui.untouched()
})

it("waits for confirmation before offering the image in another chat", () => {
  const ui = setup()
  call("pick-chat")
  fireEvent.click(screen.getByText("Chat B"))
  expect(ui.id()).toBe("B")
  expect(ui.banner()).toBeNull()
  ui.confirm()
  expect(ui.banner()).toBeTruthy()
  expect(location.pathname).toBe("/agentes/B")
  expect(ui.files().filesToSend).toHaveLength(1)
  expect(screen.getByDisplayValue("Texto de destino")).toBeTruthy()
  ui.untouched()
})

it.each(["different chat", "return to B", "session", "profile", "unmount", "new file"])(
  "rejects stale confirmation after %s", cause => {
    const ui = setup()
    call("pick-chat")
    fireEvent.click(screen.getByText("Chat B"))
    if (cause === "different chat" || cause === "return to B") ui.open("C")
    if (cause === "return to B") ui.open("B")
    if (cause === "session") act(() => invalidateAuthSession())
    if (cause === "profile") ui.switchProfile()
    if (cause === "unmount") ui.unmount()
    if (cause === "new file") ui.busy()
    ui.confirm()
    expect(ui.banner()).toBeNull()
    expect(ui.files().filesToSend.map((f: any) => f.id)).toEqual(cause === "new file" ? ["other-file"] : [])
    ui.untouched()
  },
)

it("dismisses stale pickers and never discards what the message being written has", () => {
  const ui = setup()
  call("pick-chat")
  expect(screen.getByRole("dialog")).toBeTruthy()
  ui.open("C")
  expect(screen.queryByRole("dialog")).toBeNull()
  ui.open("A")
  call("new-chat", { chatId: "C" })
  call("new-chat", { fileId: undefined })
  ui.busy()
  ui.answer()
  call("new-chat")
  expect(ui.id()).toBe("A")
  expect(ui.files().imageEditTarget.fileId).toBe("other")
  fireEvent.click(screen.getByRole("button", { name: "Cancelar respuesta a imagen" }))
  // Its files wait in their chat.
  call("new-chat")
  expect(ui.id()).toBe("new")
  expect(ui.files().filesToSend.map((f: any) => f.id)).toEqual(["sun"])
  ui.open("A")
  expect(ui.files().filesToSend.map((f: any) => f.id)).toEqual(["other-file"])
  ui.untouched()
})

it("does not rely on a cached preview when another conversation is streaming", () => {
  const ui = setup(["B"])
  call("pick-chat")
  fireEvent.click(screen.getByText("Chat B"))
  expect(ui.id()).toBe("A")
  expect(ui.banner()).toBeNull()
  ui.untouched()
})

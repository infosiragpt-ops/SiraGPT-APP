import * as React from "react"
import { act, fireEvent, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { render } from "./coding-i18n"
import ChatCodingPanel from "@/components/chat/chat-coding-panel"
import { useChatCodingWorkspace } from "@/hooks/use-chat-coding-workspace"
import { useEditorDraftBuffer } from "@/hooks/use-editor-draft-buffer"
import { emitCodingWorkspaceReady } from "@/lib/chat/coding-workspace-event"
import { draftKey } from "@/lib/agentes-coding/editor-files"

vi.mock("next/navigation", () => ({ useParams: () => ({}) }))
vi.mock("next/dynamic", () => ({
  default: () => function Editor({ value, readOnly, onChange }: {
    value: string; readOnly: boolean; onChange: (value: string) => void
  }) {
    return <textarea data-testid="test-code" value={value} readOnly={readOnly} onChange={e => onChange(e.target.value)} />
  },
}))

const chatId = "chat-a"
const project = { id: "p1", chatId, name: "Demo", status: "ready" }
const envelope = { chatId, project }
const key = draftKey("test-owner", project.id, "a.ts", chatId)!
function View({ user = "test-owner", hidden = false }: { user?: string; hidden?: boolean }) {
  const { workspace, onProjectReady, projectCheck } = useChatCodingWorkspace(user, chatId)
  const buffer = useEditorDraftBuffer(user, chatId, workspace?.projectId)
  const [open, setOpen] = React.useState(true)
  if (!workspace || hidden || !open) return null
  return <ChatCodingPanel key={buffer?.scope} chatId={chatId} userId={user} draftBuffer={buffer}
    onClose={() => setOpen(false)} onProjectReady={onProjectReady} projectCheck={projectCheck} />
}
const save = () => screen.getByTestId("agentes-coding-save")
const editor = () => screen.getByTestId("test-code")
const edit = (value: string) => fireEvent.change(editor(), { target: { value } })
const retry = () => screen.getByRole("button", { name: "Volver a comprobar el proyecto" })
const stored = () => JSON.parse(sessionStorage.getItem(key) || "null")
beforeEach(() => {
  sessionStorage.clear()
  localStorage.setItem("auth-token", "synthetic-session")
})
afterEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function open(options: { holdSave?: boolean } = {}) {
  const check = Promise.withResolvers<Response>(), confirmed = Promise.withResolvers<Response>()
  const write = Promise.withResolvers<Response>()
  let lookups = 0
  let content = "initial"
  const calls: string[] = []
  const writes: string[] = []
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const path = new URL(url).pathname.replace(/^\/api\/codex\//, "")
    const method = init.method || "GET"
    calls.push(method + " " + path)
    if (path === "access") return Response.json({ ok: true, enabled: true, canRun: true })
    if (path === "projects/by-chat/" + chatId) {
      lookups++
      if (lookups === 3) return check.promise
      if (lookups === 4) return confirmed.promise
      return Response.json(envelope)
    }
    if (path === "projects/p1/files") return Response.json({ files: ["a.ts", "b.ts"] })
    if (path === "projects/p1/file" && method === "PUT") {
      content = JSON.parse(String(init.body)).content
      writes.push(content)
      return options.holdSave ? write.promise : Response.json({ ok: true })
    }
    if (path === "projects/p1/file" && method === "GET") {
      return Response.json({ ok: true, path: "a.ts", content, revision: (content === "initial" ? "a" : "b").repeat(64),
        sizeBytes: new TextEncoder().encode(content).length, readOnly: false, truncated: false })
    }
    throw new Error("Unexpected local request")
  })
  const view = render(<View />)
  fireEvent.click(await screen.findByText("a.ts"))
  await screen.findByTestId("test-code")
  await waitFor(() => expect(lookups).toBe(3))
  edit("local")
  const pause = async () => {
    await act(async () => { check.reject(new TypeError("Connection interrupted")) })
    expect(editor()).toHaveValue("local")
    expect(retry()).toBeEnabled()
  }
  return { view, calls, writes, pause, write, confirmed }
}

it("keeps editing local, blocks remote actions through the retry and only then saves on request", async () => {
  const { calls, writes, pause, confirmed } = await open()
  await pause()
  const before = calls.length
  expect(save()).toBeDisabled()
  expect(editor()).not.toHaveAttribute("readonly")
  edit("newer")
  for (const tab of ["preview", "terminal", "changes"]) {
    expect(screen.getByTestId("agentes-coding-pane-" + tab)).toBeDisabled()
  }
  expect(screen.getByRole("button", { name: "Nuevo archivo" })).toBeDisabled()
  expect(screen.getByTestId("agentes-coding-refresh-files")).toBeDisabled()
  expect(screen.getByText("b.ts").closest("button")).toBeDisabled()
  fireEvent.click(screen.getByText("b.ts"))
  fireEvent.keyDown(editor(), { key: "s", ctrlKey: true })
  fireEvent.keyDown(editor(), { key: "s", metaKey: true })
  await act(async () => {
    window.dispatchEvent(new Event("focus"))
    document.dispatchEvent(new Event("visibilitychange"))
    emitCodingWorkspaceReady({ projectId: project.id, chatId, projectName: "Demo" }, "test-owner", chatId)
  })
  expect(calls).toHaveLength(before)
  expect(editor()).toHaveValue("newer")
  expect(retry()).toBeEnabled()
  fireEvent.click(retry())
  expect(retry()).toBeDisabled()
  expect(save()).toBeDisabled()
  edit("latest")
  fireEvent.keyDown(editor(), { key: "s", ctrlKey: true })
  await waitFor(() => expect(calls.slice(before)).toEqual(["GET projects/by-chat/chat-a"]))
  act(() => { emitCodingWorkspaceReady({ projectId: project.id, chatId, projectName: "Demo" }, "test-owner", chatId) })
  expect(save()).toBeDisabled()
  expect(stored().draft).toBe("latest")
  await act(async () => { confirmed.resolve(Response.json(envelope)) })
  expect(save()).toBeEnabled()
  expect(editor()).toHaveValue("latest")
  expect(writes).toEqual([])
  fireEvent.click(save())
  await waitFor(() => expect(stored()).toBeNull())
  expect(writes).toEqual(["latest"])
  expect(editor()).toHaveValue("latest")
})

it("allows conscious discard during a failed confirmation", async () => {
  const { calls, writes, pause } = await open()
  await pause()
  const before = calls.length
  vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true)
  const close = () => fireEvent.click(screen.getByTestId("agentes-coding-ide-collapse"))
  close()
  expect(stored().draft).toBe("local")
  close()
  expect(screen.queryByTestId("test-code")).toBeNull()
  expect(stored()).toBeNull()
  expect(calls).toHaveLength(before)
  expect(writes).toEqual([])
})

it("does not transfer a pending recheck or a draft when the account changes", async () => {
  const { view, pause, confirmed, writes } = await open()
  await pause()
  fireEvent.click(retry())
  expect(retry()).toBeDisabled()
  view.rerender(<View user="another" />)
  expect(screen.queryByDisplayValue("local")).toBeNull()
  await act(async () => { confirmed.resolve(Response.json(envelope)) })
  fireEvent.click(await screen.findByText("a.ts"))
  expect(await screen.findByTestId("test-code")).toHaveValue("initial")
  expect(writes).toEqual([])
  expect(stored()?.draft).toBe("local")
})

it("ignores a late PUT while paused and leaves the newer text marked for review", async () => {
  const { calls, writes, pause, write, confirmed } = await open({ holdSave: true })
  fireEvent.click(save())
  await waitFor(() => expect(writes).toEqual(["local"]))
  await pause()
  edit("after the write")
  const before = calls.length
  await act(async () => { write.resolve(Response.json({ ok: true })) })
  expect(calls).toHaveLength(before)
  expect(stored()).toMatchObject({ draft: "after the write", reviewRequired: true })
  expect(save()).toBeDisabled()
  fireEvent.click(retry())
  await act(async () => { confirmed.resolve(Response.json(envelope)) })
  expect(editor()).toHaveValue("after the write")
  expect(writes).toEqual(["local"])
  expect(stored()).toMatchObject({ draft: "after the write", reviewRequired: true })
})

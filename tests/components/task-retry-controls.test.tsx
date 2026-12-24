import * as React from "react"
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { NextIntlClientProvider } from "next-intl"
import es from "../../messages/es.json"
import { TaskRetryControls, TaskRetryContext, type TaskRetryHost } from "@/components/task-retry-controls"
import { agentTaskService } from "@/lib/agent-task-service"
import { writeComposerPermission, writeComposerFastMode } from "@/lib/chat/composer-session"

const offer = {
  ok: true, taskId: "task-1", chatId: "chat-1", jobId: "job-1", status: "failed", events: [],
  retry: { allowed: true, mode: "resume", attemptId: "previous" },
}
const receipt = { ok: true as const, taskId: "task-1", jobId: "job-2", after: 7 }
const check = () => screen.getByRole("button", { name: "Consultar estado" })
const resume = () => screen.findByRole("button", { name: "Reanudar tarea" })

function fixture() {
  const get = vi.spyOn(agentTaskService, "getTaskEvents").mockResolvedValue(offer)
  const post = vi.spyOn(agentTaskService, "retryTask").mockResolvedValue(receipt)
  const follow = vi.fn(() => true)
  const release = vi.fn()
  const reserve = vi.fn<TaskRetryHost["reserve"]>(() => ({ follow, release }))
  const ui = (ownerId = "owner", chatId = "chat-1", taskId = "task-1") => (
    <NextIntlClientProvider locale="es" messages={es} timeZone="UTC">
      <TaskRetryContext.Provider value={{ ownerId, chatId, reserve }}>
        <TaskRetryControls taskId={taskId} messageId="msg-1" />
      </TaskRetryContext.Provider>
    </NextIntlClientProvider>
  )
  return { ...render(ui()), ui, get, post, follow, release, reserve }
}
afterEach(() => { cleanup(); vi.restoreAllMocks(); sessionStorage.clear() })

describe("what has nothing to resume is asked for again", () => {
  const draw = (askAgain: TaskRetryHost["askAgain"], taskId?: string) => render(
    <NextIntlClientProvider locale="es" messages={es} timeZone="UTC">
      <TaskRetryContext.Provider value={{ ownerId: "owner", chatId: "chat-1", reserve: vi.fn(), askAgain }}>
        <TaskRetryControls taskId={taskId} messageId="msg-1" />
      </TaskRetryContext.Provider>
    </NextIntlClientProvider>)

  it("with one click, also when it never reached the server", () => {
    const get = vi.spyOn(agentTaskService, "getTaskEvents")
    for (const taskId of ["task-1", undefined]) {
      // What the click does is read then: the chat moves on after the card is drawn.
      const first = vi.fn(), now = vi.fn()
      const askAgain = vi.fn<NonNullable<TaskRetryHost["askAgain"]>>(() => now).mockReturnValueOnce(first)
      draw(askAgain, taskId)
      fireEvent.click(screen.getByRole("button", { name: "Intentar de nuevo" }))
      expect(askAgain).toHaveBeenCalledWith("msg-1")
      expect([first.mock.calls.length, now.mock.calls.length]).toEqual([0, 1])
      cleanup()
    }
    expect(get).not.toHaveBeenCalled()
  })

  it("and a document task still asks the server first", () => {
    draw(() => null, "task-1")
    expect(check()).toBeInTheDocument()
    cleanup()
    draw(() => null)
    expect(screen.queryByRole("button")).toBeNull()
  })
})

describe("manual retries require fresh, scoped task receipts", () => {
  it.each([
    { taskId: "other" }, { chatId: "other" }, { chatId: null }, { ok: false },
    { retry: undefined }, { retry: { ...offer.retry, allowed: false } },
    { retry: { ...offer.retry, attemptId: "" } }, { status: "unknown" },
    { retry: { ...offer.retry, mode: "unexpected" } },
  ])("will not submit or follow an unverified receipt %j", async mismatch => {
    const { get, reserve, post } = fixture()
    get.mockResolvedValue({ ...offer, ...mismatch })
    fireEvent.click(check())
    await screen.findByText(/No se pudo comprobar|Revisa el resultado/)
    expect(screen.queryByRole("button", { name: /Reanudar tarea|Empezar de nuevo/ })).toBeNull()
    expect(post).not.toHaveBeenCalled()
    expect(reserve).not.toHaveBeenCalled()
  })

  it.each(["queued", "running", "completed"])("recovers a %s attempt by GET only", async status => {
    const { get, reserve, follow, post } = fixture()
    get.mockResolvedValue({ ...offer, status })
    fireEvent.click(check())
    await screen.findByText("Actualizando la tarea…")
    expect(reserve).toHaveBeenCalledWith("task-1", "msg-1")
    expect(follow).toHaveBeenCalledWith("job-1")
    expect(post).not.toHaveBeenCalled()
  })

  it.each(["retry_outcome_unknown", "retry_in_progress"])("keeps a %s receipt read-only", async reason => {
    const { get, post, reserve } = fixture()
    get.mockResolvedValue({ ...offer, retry: { allowed: false, reason } })
    fireEvent.click(check())
    expect(await screen.findByText(/No se confirmó el reintento/)).toBeInTheDocument()
    expect(check()).toBeEnabled()
    expect(post).not.toHaveBeenCalled()
    expect(reserve).not.toHaveBeenCalled()
  })

  it("describes a restart accurately and acquires the host before posting", async () => {
    const { get, post, reserve } = fixture()
    get.mockResolvedValue({ ...offer, retry: { ...offer.retry, mode: "restart" } })
    reserve.mockReturnValue(null)
    fireEvent.click(check())
    const start = await screen.findByRole("button", { name: "Empezar de nuevo" })
    expect(screen.getByText(/repetirá la tarea desde el inicio/)).toBeInTheDocument()
    fireEvent.click(start)
    expect(await screen.findByText(/Hay otra operación/)).toBeInTheDocument()
    expect(post).not.toHaveBeenCalled()
  })

  it("reserves synchronously and hands the exact acknowledged cursor to the poller", async () => {
    const { follow, post, release } = fixture()
    fireEvent.click(check())
    const action = await resume()
    await act(async () => { action.click(); action.click() })
    expect(post).toHaveBeenCalledTimes(1)
    expect(post).toHaveBeenCalledWith("task-1", "previous", "chat-1", "default", expect.any(AbortSignal))
    expect(follow).toHaveBeenCalledWith("job-2", 7)
    expect(release).toHaveBeenCalledOnce()
  })

  it.each(["read", "protected", "workspace", "fast", "changed back"] as const)(
    "will not replay an approved offer under a different permission (%s)", async mode => {
      const { post, reserve } = fixture()
      fireEvent.click(check())
      const button = await resume()
      if (mode === "fast") writeComposerFastMode(true, "owner")
      else if (mode === "changed back") {
        writeComposerPermission("read", "owner")
        writeComposerPermission("default", "owner")
      } else writeComposerPermission(mode, "owner")
      fireEvent.click(button)
      await screen.findByText(/permisos cambiaron/)
      expect(reserve).not.toHaveBeenCalled()
      expect(post).not.toHaveBeenCalled()
    },
  )

  it("an uncertain result cannot re-enable a second POST from the same attempt", async () => {
    const { get, post, follow } = fixture()
    post.mockRejectedValue(new Error("response lost"))
    fireEvent.click(check())
    fireEvent.click(await resume())
    await screen.findByText(/No se confirmó el reintento/)
    await act(async () => check().click())
    expect(screen.queryByText("Reanudar tarea")).toBeNull()
    expect(get).toHaveBeenCalledTimes(3)
    expect(post).toHaveBeenCalledTimes(1)
    expect(follow).not.toHaveBeenCalled()
    get.mockResolvedValue({ ...offer, status: "running", jobId: "job-2" })
    fireEvent.click(check())
    await screen.findByText("Actualizando la tarea…")
    expect(follow).toHaveBeenCalledWith("job-2")
    expect(post).toHaveBeenCalledTimes(1)
  })

  it.each([["other"], ["owner", "chat-2"], ["owner", "chat-1", "task-2"]])(
    "forgets an old offer after a change of scope %j", async (owner, chat, task) => {
      const { post, rerender, ui } = fixture()
      fireEvent.click(check())
      await resume()
      rerender(ui(owner, chat, task))
      expect(check()).toBeEnabled()
      expect(screen.queryByText("Reanudar tarea")).toBeNull()
      expect(post).not.toHaveBeenCalled()
    },
  )
})

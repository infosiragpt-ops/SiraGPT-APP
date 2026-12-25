import * as React from "react"
import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { useDraftFiles } from "@/hooks/use-composer-uploads"
import { invalidateAuthSession } from "@/lib/authenticated-fetch"

const setup = () => {
  const openChat: { current: string | null } = { current: "A" }
  const hook = renderHook((at: { owner: string }) => useDraftFiles(at.owner, openChat), { initialProps: { owner: "reader" } })
  return {
    hook,
    openChat,
    files: () => hook.result.current.uploadedFiles,
    open: (chatId: string | null, owner = "reader") => {
      openChat.current = chatId
      hook.rerender({ owner })
    },
    attach: (...files: any[]) => act(() => hook.result.current.setUploadedFiles(files)),
  }
}
/** What the browser asks when the page is about to close. */
const leaving = () => {
  const event = new Event("beforeunload", { cancelable: true })
  window.dispatchEvent(event)
  return event.defaultPrevented
}
afterEach(cleanup)

it("each chat keeps the files of its unsent message", () => {
  const f = setup()
  f.attach({ id: "a" })
  f.open("B")
  expect(f.files()).toEqual([])
  f.attach({ id: "b" })
  f.open(null)
  expect(f.files()).toEqual([])
  f.attach({ id: "home" })
  // Sending from one chat leaves the others as they are.
  f.open("B")
  f.attach()
  f.open("A")
  expect(f.files()).toEqual([{ id: "a" }])
  f.open(null)
  expect(f.files()).toEqual([{ id: "home" }])
})

it("what is attached right after opening a chat goes to it, without waiting for a render", () => {
  const f = setup()
  act(() => {
    f.openChat.current = "B"
    f.hook.result.current.setUploadedFiles([{ id: "one" }])
    f.hook.result.current.setUploadedFiles(rows => [...rows, { id: "two" }])
    expect(f.hook.result.current.attachedFiles()).toEqual([{ id: "one" }, { id: "two" }])
  })
  expect(f.files()).toHaveLength(2)
  f.open("A")
  expect(f.files()).toEqual([])
})

it("a file that is processed is up to date in every chat that has it", () => {
  const f = setup()
  f.attach({ id: "a", status: "processing" })
  f.open("B")
  f.attach({ id: "a", status: "processing" }, { id: "b" })
  const before = f.files()
  act(() => f.hook.result.current.draftFiles.update(row => row))
  expect(f.files()).toBe(before)
  act(() => f.hook.result.current.draftFiles.update(row => row.id === "a" ? { ...row, status: "ready" } : row))
  expect(f.files()).toEqual([{ id: "a", status: "ready" }, { id: "b" }])
  f.open("A")
  expect(f.files()).toEqual([{ id: "a", status: "ready" }])
})

it.each(["account", "session"])("a change of %s leaves nothing behind", async kind => {
  const f = setup()
  f.attach({ id: "a" })
  f.open("B")
  f.attach({ id: "b" })
  if (kind === "session") act(() => invalidateAuthSession())
  else f.open("B", "other")
  expect(f.files()).toEqual([])
  f.attach({ id: "next" })
  f.open("B", kind === "session" ? "reader" : "other")
  expect(f.files()).toEqual([{ id: "next" }])
  f.open("A", "reader")
  expect(f.files()).toEqual([])
})

it("the browser asks before closing while any chat uploads, and only then", () => {
  const f = setup()
  expect(leaving()).toBe(false)
  f.attach({ tempId: "video", status: "uploading" })
  f.open("B")
  f.attach({ tempId: "screenshot", status: "uploading" })
  expect(leaving()).toBe(true)
  f.attach({ tempId: "screenshot", id: "s", status: "ready" })
  expect(leaving()).toBe(true)
  act(() => f.hook.result.current.draftFiles.forget("A"))
  expect(leaving()).toBe(false)
  f.attach({ tempId: "third", status: "uploading" })
  expect(leaving()).toBe(true)
  f.hook.unmount()
  expect(leaving()).toBe(false)
})

it("survives the double mount of development", () => {
  const openChat = { current: "A" }
  const hook = renderHook(() => useDraftFiles("reader", openChat), { wrapper: React.StrictMode })
  act(() => hook.result.current.setUploadedFiles([{ id: "a" }]))
  expect(hook.result.current.uploadedFiles).toEqual([{ id: "a" }])
  const quiet = vi.fn()
  const stop = hook.result.current.draftFiles.subscribe(quiet)
  act(() => hook.result.current.setUploadedFiles(rows => rows))
  expect(quiet).not.toHaveBeenCalled()
  stop()
})

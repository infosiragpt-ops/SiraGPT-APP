import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { AuthGuard } from "@/components/auth-guard"
import { AuthProvider, useAuth } from "@/lib/auth-context-integrated"
import { COOKIE_SESSION_NOTICE, invalidateAuthSession } from "@/lib/authenticated-fetch"
import { ChatSearchDialog, useChatSearchOpen } from "@/components/ChatSearchDialog"

const { currentUser, search, listing, select, push } = vi.hoisted(() => ({
  currentUser: vi.fn(), search: vi.fn(), listing: vi.fn(), select: vi.fn(), push: vi.fn(),
}))
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }), usePathname: () => "/agentes" }))
vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }))
vi.mock("@/lib/api", () => ({
  apiClient: { getCurrentUser: currentUser, searchChats: search, setToken: vi.fn() },
}))
vi.mock("@/lib/projects-service", () => ({ projectsService: { list: listing } }))
vi.mock("@/lib/chat-context-integrated", () => ({
  useChatList: () => ({
    chats: [
      { userId: "A", id: "a", title: "Local A" },
      { userId: "B", id: "b", title: "Local B" },
      { id: "unknown", title: "Unconfirmed" },
    ],
    selectChat: select, loadMoreChats: vi.fn(), hasMoreChats: false, isLoadingMore: false,
  }),
}))

let actor: string
let refresh: () => Promise<void>
let toggle: () => Promise<void>
const sent: string[] = []
const hits = { results: [{ chatId: "a", chatTitle: "First answer", snippet: "example result" }] }
const project = { id: "p", name: "Project A", updatedAt: "2026-01-01T00:00:00Z" }
const asUser = (id: string) => ({ user: { id } })
const type = () => fireEvent.change(screen.getByRole("textbox"), { target: { value: "example" } })
const debounce = () => act(async () => { vi.advanceTimersByTime(300) })
const change = async (next: string) => {
  actor = next
  await act(async () => refresh())
}

function SidebarSearch() {
  const { user, refreshUser } = useAuth()
  const [open, setOpen] = useChatSearchOpen(user?.id)
  toggle = async () => { await act(async () => { setOpen(current => !current) }) }
  refresh = refreshUser
  return <ChatSearchDialog open={open} onOpenChange={setOpen} />
}

const originalScroll = HTMLElement.prototype.scrollIntoView
beforeEach(async () => {
  vi.useFakeTimers()
  vi.resetAllMocks()
  actor = "A"
  sent.length = 0
  localStorage.clear()
  currentUser.mockImplementation(async () => asUser(actor))
  search.mockImplementation(async query => { sent.push(actor + ":" + query); return hits })
  listing.mockImplementation(async () => actor === "A" ? [project] : [])
  HTMLElement.prototype.scrollIntoView = vi.fn()
  await act(async () => {
    render(<AuthProvider><AuthGuard><SidebarSearch /></AuthGuard></AuthProvider>)
  })
  await toggle()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  localStorage.clear()
  HTMLElement.prototype.scrollIntoView = originalScroll
})

it.each(["B", "A→B→A"])("drops the first text before dispatch on a profile change to %s", async target => {
  type()
  await change("B")
  if (target !== "B") await change("A")
  await debounce()
  expect(sent).toEqual([])
  expect(screen.queryByRole("textbox")).toBeNull()
  expect(listing).toHaveBeenCalledOnce()
  await toggle()
  await debounce()
  expect(screen.getByRole("textbox")).toHaveValue("")
  expect(sent).toEqual([])
})

it("aborts the old search even if its provider responds late and the dialog reopens", async () => {
  const reply = Promise.withResolvers<unknown>()
  search.mockReturnValueOnce(reply.promise)
  type()
  await debounce()
  const signal = search.mock.calls[0][1].signal
  await change("B")
  expect(signal.aborted).toBe(true)
  await toggle()
  await act(async () => reply.resolve(hits))
  expect(screen.queryByText("First answer")).toBeNull()
  expect(screen.queryByText("Project A")).toBeNull()
  expect(screen.queryByText("Local A")).toBeNull()
  expect(screen.queryByText("Unconfirmed")).toBeNull()
  expect(screen.getByText("Local B")).toBeVisible()
  fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" })
  expect(select.mock.calls).toEqual([["b"]])
  expect(search).toHaveBeenCalledOnce()
})

it("ignores an old project response without treating team projects as personal chats", async () => {
  await toggle()
  const pending = Promise.withResolvers<unknown>()
  listing.mockReturnValueOnce(pending.promise)
  await toggle()
  await change("B")
  listing.mockResolvedValueOnce([{ ...project, id: "shared", name: "Team project", organizationId: "team" }])
  await toggle()
  await act(async () => pending.resolve([project]))
  expect(screen.queryByText("Project A")).toBeNull()
  fireEvent.click(screen.getByText("Team project"))
  expect(push.mock.calls).toEqual([["/projects/shared"]])
})

it("does not refetch search or projects after a normal same-account refresh", async () => {
  type()
  await change("A")
  await debounce()
  expect(sent).toEqual(["A:example"])
  expect(screen.getByText("First answer")).toBeVisible()
  await change("A")
  await debounce()
  expect(search).toHaveBeenCalledOnce()
  expect(listing).toHaveBeenCalledOnce()
})

it("closes on session invalidation before the profile renders", async () => {
  type()
  act(() => invalidateAuthSession())
  await debounce()
  expect(screen.queryByRole("textbox")).toBeNull()
  expect(search).not.toHaveBeenCalled()
})

it("also cancels during guarded cookie revalidation and waits for a fresh request", async () => {
  const pending = Promise.withResolvers<unknown>()
  currentUser.mockReturnValueOnce(pending.promise)
  type()
  actor = "B"
  localStorage.setItem(COOKIE_SESSION_NOTICE, "recheck:1")
  act(() => {
    window.dispatchEvent(new StorageEvent("storage", { key: COOKIE_SESSION_NOTICE, newValue: "recheck:1", storageArea: localStorage }))
  })
  await debounce()
  await act(async () => pending.resolve(asUser("B")))
  expect(search).not.toHaveBeenCalled()
  expect(screen.queryByRole("textbox")).toBeNull()
  await toggle()
  expect(screen.getByRole("textbox")).toHaveValue("")
})

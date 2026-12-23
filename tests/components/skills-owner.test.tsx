import { act, cleanup, renderHook, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const api = vi.hoisted(() => ({ listChatSkills: vi.fn() }))
vi.mock("@/lib/api", () => ({ apiClient: api }))
import { consumeTrySkill, emitSkillsChanged, requestTrySkill } from "@/lib/chat/skills-events"
import { useComposerSkills } from "@/lib/chat/use-composer-skills"
import { useChatDraft } from "@/hooks/use-chat-draft"
import { adoptUnboundComposerQueueItems, createPersistedComposerQueueItem } from "@/lib/chat/composer-queue"

const one = { name: "solar", title: "Solar", description: "Energía", source: "biblioteca" as const }
const two = { ...one, name: "agua", title: "Agua" }

function mount() {
  return renderHook(({ user, chat }: { user: string; chat: string | null }) => useComposerSkills(user, chat),
    { initialProps: { user: "a", chat: "uno" as string | null } })
}
beforeEach(() => { api.listChatSkills.mockReset() })
afterEach(() => { cleanup(); vi.restoreAllMocks(); window.sessionStorage.clear(); window.localStorage.clear() })

function composer() {
  return renderHook(({ user, chat }: { user: string; chat: string | null }) => {
    const draft = useChatDraft(chat, user)
    const skills = useComposerSkills(user, chat)
    const created = (temporary: string | null, id: string) => {
      if (draft.adoptTemporary(temporary, id)) skills.bind(id, temporary)
    }
    return { draft, skills, created }
  }, { initialProps: { user: "a", chat: null as string | null } })
}

describe("private skill selections and in-flight catalogs", () => {
  it.each(["adopted", "occupied", "new", "different-temp", "changed-owner"] as const)(
    "only transfers a temporary selection with the exact accepted draft (%s)", outcome => {
      const hook = composer()
      const initial = hook.result.current
      const temporary = "temp-chat-1"
      act(() => initial.draft.startTemporary(temporary))
      hook.rerender({ user: "a", chat: temporary })
      act(() => {
        hook.result.current.draft.save("Seguimiento")
        hook.result.current.skills.select(one)
      })
      if (outcome === "occupied") localStorage.setItem("sira:chat-draft:a:real", "Borrador existente")
      if (outcome === "changed-owner") {
        hook.rerender({ user: "b", chat: temporary })
        hook.rerender({ user: "a", chat: temporary })
      }
      if (outcome === "new" || outcome === "different-temp") {
        hook.rerender({ user: "a", chat: outcome === "new" ? null : "temp-chat-2" })
        expect(hook.result.current.skills.selectedNames).toEqual([])
        act(() => hook.result.current.skills.select(two))
      }
      act(() => initial.created(temporary, "real"))
      hook.rerender({ user: "a", chat: "real" })
      const text = outcome === "adopted" ? "Seguimiento" : outcome === "occupied" ? "Borrador existente" : null
      expect(hook.result.current.draft.loadInitial()).toBe(text)
      expect(hook.result.current.skills.selectedNames).toEqual(outcome === "adopted" ? ["solar"] : [])
    },
  )

  it("consumes only the initial picks before slow classification, even on reselect", () => {
    const hook = composer()
    act(() => hook.result.current.skills.select(one))
    const first = hook.result.current
    const sent = first.skills.selectedNames
    act(() => first.skills.consume())
    expect(hook.result.current.skills.selectedNames).toEqual([])
    const temporary = "temp-chat-3"
    hook.rerender({ user: "a", chat: temporary })
    const queued = createPersistedComposerQueueItem({
      id: "second", ownerId: "a", chatId: temporary, idempotencyKey: "k2", msg: "Otro tema", files: [],
      choices: { skills: hook.result.current.skills.selectedNames },
    })
    act(() => {
      hook.result.current.skills.select(two)
      hook.result.current.skills.select(one)
      hook.result.current.draft.save("Pendiente")
      first.created(temporary, "real")
    })
    hook.rerender({ user: "a", chat: "real" })
    expect(sent).toEqual(["solar"])
    expect(adoptUnboundComposerQueueItems([queued], "real", temporary, "a").items[0].choices?.skills).toBeUndefined()
    expect(hook.result.current.skills.selectedNames).toEqual(["agua", "solar"])
  })

  it("preserves skills explicitly picked for a later turn during a preflight on the same chat", () => {
    const hook = mount()
    act(() => hook.result.current.select(one))
    const submitted = hook.result.current
    act(() => {
      hook.result.current.remove(one.name)
      hook.result.current.select(two)
      hook.result.current.select(one)
      submitted.consume()
    })
    expect(submitted.selectedNames).toEqual(["solar"])
    expect(hook.result.current.selectedNames).toEqual(["agua", "solar"])
  })

  it("discards stale chips, catalog and callbacks when switching accounts twice", async () => {
    let release!: (value: unknown) => void
    api.listChatSkills.mockReturnValueOnce(new Promise(resolve => { release = resolve }))
      .mockResolvedValueOnce({ skills: [two] })
    const hook = mount()
    const previous = hook.result.current
    act(() => { previous.ensureLoaded(); previous.select(one) })
    expect(hook.result.current.selectedNames).toEqual(["solar"])
    hook.rerender({ user: "b", chat: "uno" })
    expect(hook.result.current.selectedNames).toEqual([])
    expect(hook.result.current.status).toBe("idle")
    act(() => { hook.result.current.ensureLoaded(); hook.result.current.select(two) })
    await waitFor(() => expect(hook.result.current.catalog).toEqual([two]))
    await act(async () => { previous.clear(); previous.select(one); release({ skills: [one] }) })
    expect(hook.result.current.catalog).toEqual([two])
    expect(hook.result.current.selectedNames).toEqual(["agua"])
    hook.rerender({ user: "a", chat: "uno" })
    act(() => { previous.select(one); previous.reload() })
    expect(hook.result.current.selectedNames).toEqual([])
    expect(hook.result.current.catalog).not.toContainEqual(two)
    expect(api.listChatSkills).toHaveBeenCalledTimes(2)
  })

  it("keeps an unsent follow-up only when the draft is adopted by the chat that was just created", () => {
    const hook = mount()
    hook.rerender({ user: "a", chat: null })
    act(() => { hook.result.current.select(one); hook.result.current.bind("creado") })
    hook.rerender({ user: "a", chat: "creado" })
    expect(hook.result.current.selectedNames).toEqual(["solar"])
    hook.rerender({ user: "a", chat: null })
    act(() => { hook.result.current.select(two); hook.result.current.bind("otro") })
    hook.rerender({ user: "a", chat: "diferente" })
    expect(hook.result.current.selectedNames).toEqual([])
  })

  it("blocks unowned trials, future timestamps, partial writes and mismatched ownership", () => {
    const stored = (data: unknown) => window.sessionStorage.setItem("sira:try-skill:v2", JSON.stringify(data))
    const data = { at: Date.now(), skill: one, ownerId: "a" }
    stored(data)
    expect(consumeTrySkill("a")).toBeNull()
    for (const invalid of [data, { ...data, at: Date.now() + 86400 }, { skill: one, at: Date.now() }]) {
      window.sessionStorage.setItem("sira:try-skill:owner", "b")
      stored(invalid)
      expect(consumeTrySkill("b")).toBeNull()
      expect(window.sessionStorage.length).toBe(0)
    }
    window.sessionStorage.setItem("sira:try-skill:owner", "a")
    stored({ ...data, at: Date.now() + 86400 })
    expect(consumeTrySkill("a")).toBeNull()
    window.sessionStorage.setItem("sira:try-skill", JSON.stringify(data))
    expect(consumeTrySkill("a")).toBeNull()
    expect(window.sessionStorage.length).toBe(0)
  })

  it("keeps a live handoff when storing it fails and discards it after the deadline", () => {
    const hook = mount()
    const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("unavailable") })
    act(() => requestTrySkill(one, "a"))
    hook.rerender({ user: "a", chat: null })
    expect(hook.result.current.selectedNames).toEqual(["solar"])
    hook.rerender({ user: "a", chat: "otro" })
    act(() => requestTrySkill(two, "a"))
    set.mockRestore()
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 6 * 60_000)
    hook.rerender({ user: "a", chat: null })
    expect(hook.result.current.selectedNames).toEqual([])
  })

  it("keeps the newest catalog if a refresh settles before an older response", async () => {
    let release!: (value: unknown) => void
    api.listChatSkills.mockReturnValueOnce(new Promise(resolve => { release = resolve }))
      .mockResolvedValueOnce({ skills: [two] })
    const hook = mount()
    act(() => hook.result.current.ensureLoaded())
    act(() => emitSkillsChanged())
    await waitFor(() => expect(hook.result.current.catalog).toEqual([two]))
    await act(async () => { release({ skills: [one] }) })
    expect(hook.result.current.catalog).toEqual([two])
  })

  it("never delivers a stored or live try action to a different account", () => {
    requestTrySkill(one, "a")
    expect(consumeTrySkill("b")).toBeNull()
    expect(consumeTrySkill("a")).toBeNull()
    const hook = mount()
    act(() => requestTrySkill(two, "b"))
    expect(hook.result.current.selectedNames).toEqual([])
    hook.rerender({ user: "a", chat: null })
    expect(hook.result.current.selectedNames).toEqual([])
  })

  it("waits for the new chat, never selecting the new skill in the source or the next unrelated chat", () => {
    const hook = mount()
    act(() => requestTrySkill(one, "a"))
    expect(hook.result.current.selectedNames).toEqual([])
    hook.rerender({ user: "a", chat: null })
    expect(hook.result.current.selectedNames).toEqual(["solar"])
    hook.rerender({ user: "a", chat: "otro" })
    expect(hook.result.current.selectedNames).toEqual([])
    act(() => requestTrySkill(two, "a"))
    hook.rerender({ user: "a", chat: "diferente" })
    hook.rerender({ user: "a", chat: null })
    expect(hook.result.current.selectedNames).toEqual([])
  })
})

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  canReplayComposerRequest,
  clearComposerSessions,
  composerGenerateFlags,
  composerRevision,
  readComposerFastMode,
  readComposerPermission,
  sameComposerRevision,
  subscribeComposerSession,
  supportsBackgroundTask,
  writeComposerFastMode,
  writeComposerPermission,
} from "@/lib/chat/composer-session"

describe("per-account composer settings within a tab", () => {
  beforeEach(() => { localStorage.clear(); sessionStorage.clear() })
  afterEach(() => { vi.restoreAllMocks(); clearComposerSessions() })

  it("never adopts a previous browser-wide grant and isolates account choices", () => {
    localStorage.setItem("sira.composer.access", "full")
    localStorage.setItem("sira.composer.fast", "1")
    expect(composerGenerateFlags("a")).toEqual({ permission: "default" })
    writeComposerPermission("full", "a")
    writeComposerFastMode(true, "a")
    writeComposerPermission("protected", "b")
    expect(composerGenerateFlags("a")).toEqual({ permission: "full", disableAgentic: true })
    expect(composerGenerateFlags("b")).toEqual({ permission: "protected" })
    expect(readComposerFastMode("b")).toBe(false)
    expect(readComposerPermission(null)).toBe("default")
    writeComposerPermission("full", null)
    expect(readComposerPermission(" ")).toBe("default")
    expect(supportsBackgroundTask("full", "a")).toBe(false)
    expect(supportsBackgroundTask("protected", "b")).toBe(false)
    expect(supportsBackgroundTask("default", "c")).toBe(true)
    expect(localStorage.length).toBe(2)
  })

  it("compares opaque revisions even after switching back and ignores no-op clicks", () => {
    const initial = composerRevision("a")
    writeComposerPermission("read", "a")
    const read = composerRevision("a")
    expect(read).not.toBe(initial)
    expect(sameComposerRevision("a", read)).toBe(true)
    expect(sameComposerRevision("b", read)).toBe(false)
    writeComposerPermission("read", "a")
    expect(composerRevision("a")).toBe(read)
    writeComposerPermission("full", "a")
    writeComposerPermission("read", "a")
    expect(sameComposerRevision("a", read)).toBe(false)
    const beforeFast = composerRevision("a")
    writeComposerFastMode(true, "a")
    writeComposerFastMode(false, "a")
    expect(sameComposerRevision("a", beforeFast)).toBe(false)
    expect(sameComposerRevision("a", undefined)).toBe(false)
    expect(sameComposerRevision(null, initial)).toBe(false)
  })

  it("defers stale or more powerful offline requests before any retry", () => {
    const request = { permission: "full" }
    expect(canReplayComposerRequest("a", request)).toBe(false)
    writeComposerPermission("full", "a")
    expect(canReplayComposerRequest("a", request)).toBe(true)
    expect(canReplayComposerRequest("a", { permission: "read", disableAgentic: true })).toBe(false)
    writeComposerFastMode(true, "a")
    expect(canReplayComposerRequest("a", request)).toBe(false)
    expect(canReplayComposerRequest("a", { ...request, disableAgentic: true })).toBe(true)
    writeComposerPermission("read", "a")
    expect(canReplayComposerRequest("a", request)).toBe(false)
    expect(canReplayComposerRequest("a", { permission: "read" })).toBe(false)
    expect(canReplayComposerRequest("a", composerGenerateFlags("a"))).toBe(true)
  })

  it("survives blocked storage with the same restrictions as the menu, then clears only its own keys", () => {
    sessionStorage.setItem("unrelated", "keep")
    const notify = vi.fn()
    const unsubscribe = subscribeComposerSession(notify)
    writeComposerPermission("full", "a")
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("quota") })
    writeComposerPermission("read", "a")
    expect(composerGenerateFlags("a")).toEqual({ permission: "read", disableAgentic: true })
    expect(composerGenerateFlags("b")).toEqual({ permission: "default" })
    clearComposerSessions()
    expect(notify).toHaveBeenCalledTimes(3)
    expect(composerGenerateFlags("a")).toEqual({ permission: "default" })
    expect(sessionStorage.getItem("unrelated")).toBe("keep")
    unsubscribe()
  })

  it("cannot manufacture a grant from malformed or partial session data", () => {
    for (const [i, raw] of ["{", "null", "{}", '{"permission":"full","fast":false,"revision":"initial"}'].entries()) {
      const owner = "test-" + i
      sessionStorage.setItem("sira.composer.session:v2:" + owner, raw)
      expect(composerGenerateFlags(owner)).toEqual({ permission: "read", disableAgentic: true })
      expect(canReplayComposerRequest(owner, { permission: "full" })).toBe(false)
      expect(sameComposerRevision(owner, "initial")).toBe(false)
    }
  })
})

describe("recuperación de permisos del compositor", () => {
  const owner = "qa-composer"
  const key = "sira.composer.session:v2:" + owner
  const reload = () => {
    vi.resetModules()
    return import("@/lib/chat/composer-session")
  }
  beforeEach(() => { sessionStorage.clear() })
  afterEach(() => { vi.restoreAllMocks() })

  it("mantiene una reducción de permiso al recargar cuando ya no queda espacio para un valor mayor", async () => {
    const a = await reload()
    a.writeComposerPermission("full", owner)
    const old = a.composerRevision(owner)
    const max = sessionStorage.getItem(key)!.length
    const set = Storage.prototype.setItem
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function(this: Storage, k, v) {
      if (k === key && v.length > max) throw new DOMException("full", "QuotaExceededError")
      set.call(this, k, v)
    })
    a.writeComposerPermission("protected", owner)
    expect(a.composerGenerateFlags(owner)).toEqual({ permission: "protected" })
    const changed = a.composerRevision(owner)
    expect(changed).not.toBe(old)
    const b = await reload()
    expect(b.composerGenerateFlags(owner)).toEqual({ permission: "protected" })
    expect(b.sameComposerRevision(owner, changed)).toBe(true)
    expect(b.sameComposerRevision(owner, old)).toBe(false)
    expect(b.canReplayComposerRequest(owner, { permission: "full" })).toBe(false)
    // The compact representation remains writable when size can never grow.
    b.writeComposerFastMode(true, owner)
    b.writeComposerPermission("read", owner)
    b.writeComposerPermission("workspace", owner)
    const c = await reload()
    expect(c.composerGenerateFlags(owner)).toEqual({ permission: "workspace", disableAgentic: true })
    expect(c.sameComposerRevision(owner, changed)).toBe(false)
  })

  it("retira la versión previa si el navegador rechaza todas las escrituras", async () => {
    const a = await reload()
    a.writeComposerPermission("full", owner)
    const old = a.composerRevision(owner)
    const blocked = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("quota") })
    a.writeComposerPermission("read", owner)
    expect(a.composerGenerateFlags(owner)).toEqual({ permission: "read", disableAgentic: true })
    expect(sessionStorage.getItem(key)).toBeNull()
    blocked.mockRestore()
    const b = await reload()
    expect(b.sameComposerRevision(owner, old)).toBe(false)
    expect(b.canReplayComposerRequest(owner, { permission: "full" })).toBe(false)
  })

  it("impide recuperar un permiso previo si falla el borrado al salir", async () => {
    const a = await reload()
    a.writeComposerPermission("full", owner)
    const old = a.composerRevision(owner)
    sessionStorage.setItem("unrelated", "keep")
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => { throw new Error("blocked") })
    a.clearComposerSessions()
    expect(a.sameComposerRevision(owner, old)).toBe(false)
    vi.restoreAllMocks()
    const b = await reload()
    expect(b.readComposerPermission(owner)).toBe("default")
    expect(sessionStorage.getItem("unrelated")).toBe("keep")
  })

  it("invalida el valor antiguo si el acceso al navegador vuelve tras fallar tanto escritura como borrado", async () => {
    const a = await reload()
    a.writeComposerPermission("full", owner)
    const old = a.composerRevision(owner)
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked") })
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => { throw new Error("blocked") })
    a.writeComposerPermission("protected", owner)
    expect(a.composerGenerateFlags(owner)).toEqual({ permission: "protected" })
    vi.restoreAllMocks()
    expect(a.composerGenerateFlags(owner)).toEqual({ permission: "protected" })
    const b = await reload()
    expect(b.composerGenerateFlags(owner)).toEqual({ permission: "protected" })
    expect(b.sameComposerRevision(owner, old)).toBe(false)
  })

  it("al cerrar sesión sin acceso al almacén descarta los permisos, también cuando el acceso regresa", async () => {
    const a = await reload()
    a.writeComposerPermission("full", owner)
    a.writeComposerPermission("workspace", "other")
    sessionStorage.setItem("unrelated", "keep")
    const denied = vi.spyOn(window, "sessionStorage", "get").mockImplementation(() => { throw new Error("denied") })
    a.clearComposerSessions()
    denied.mockRestore()
    expect(a.readComposerPermission(owner)).toBe("default")
    expect(a.readComposerPermission("other")).toBe("default")
    expect(sessionStorage.getItem("unrelated")).toBe("keep")
    expect((await reload()).readComposerPermission(owner)).toBe("default")
  })

  it("stabilizes a failed read and permits an explicit choice while storage stays inaccessible", async () => {
    const a = await reload()
    a.writeComposerPermission("full", owner)
    const old = a.composerRevision(owner)
    const denied = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked") })
    expect(a.composerGenerateFlags(owner)).toEqual({ permission: "read", disableAgentic: true })
    const restricted = a.composerRevision(owner)
    expect(restricted).not.toBe(old)
    expect(a.sameComposerRevision(owner, restricted)).toBe(true)
    a.writeComposerPermission("protected", owner)
    const changed = a.composerRevision(owner)
    expect(changed).not.toBe(restricted)
    expect(a.composerGenerateFlags(owner)).toEqual({ permission: "protected" })
    denied.mockRestore()
    expect(a.sameComposerRevision(owner, changed)).toBe(true)
    const b = await reload()
    expect(b.readComposerPermission(owner)).toBe("protected")
    expect(b.sameComposerRevision(owner, old)).toBe(false)
  })

  it("blocks malformed compact grants", async () => {
    const revision = "00000000-0000-4000-8000-000000000001"
    for (const raw of [
      JSON.stringify({ permission: "full", fast: false, r: revision }),
      JSON.stringify({ permission: "full", fast: false, r: revision, revision }),
      JSON.stringify({ permission: "full", fast: "false", r: revision }).padEnd(82),
      JSON.stringify({ permission: "full", fast: false, r: "initial" }).padEnd(82),
    ]) {
      sessionStorage.setItem(key, raw)
      const a = await reload()
      expect(a.composerGenerateFlags(owner)).toEqual({ permission: "read", disableAgentic: true })
      expect(a.canReplayComposerRequest(owner, { permission: "full" })).toBe(false)
    }
  })

  it("descarta un permiso antiguo si la operación no falla pero tampoco guarda nada", async () => {
    const a = await reload()
    a.writeComposerPermission("full", owner)
    const old = a.composerRevision(owner)
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {})
    a.writeComposerPermission("protected", owner)
    expect(a.composerGenerateFlags(owner)).toEqual({ permission: "protected" })
    vi.restoreAllMocks()
    const b = await reload()
    expect(b.sameComposerRevision(owner, old)).toBe(false)
    expect(b.canReplayComposerRequest(owner, { permission: "full" })).toBe(false)
  })
})

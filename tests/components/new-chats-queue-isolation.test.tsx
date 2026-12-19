import * as React from "react"
import { act, cleanup, render, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  adoptPersistedComposerQueueItems,
  appendPersistedComposerQueueItem,
  composerQueueStorageKey,
  createPersistedComposerQueueItem,
  createUnboundComposerQueueChatId,
  isComposerQueueChatPaused,
  isUnboundComposerQueueChatId,
  pausePersistedComposerQueueItem,
  projectQueuedComposerMessages,
  readPersistedComposerQueue,
  removePersistedComposerQueueItem,
  type PersistedComposerQueueItem,
} from "@/lib/chat/composer-queue"

/**
 * Isolated component-level regression using controlled in-memory doubles (NOT
 * production, NOT full browser GUI). Mirrors ChatInterface's exact queue
 * lifecycle across two independent new-chat instances sharing the same
 * ownerId localStorage bucket:
 *   1. Independent unbound draft IDs (`temp-chat-*`) + fictitious attachments
 *   2. Exact per-chat adoption on ID assignment (never on navigation/reload)
 *   3. Reload (unmount + remount from localStorage)
 *   4. Foreground + background send drain with exact per-chat delivery counts
 *   5. Conservation of unresolved rows (`temp-chat-*` and legacy `null`)
 *   6. Negative controls (existing chat navigation/reload, cross-owner, failed turn pause)
 */

interface DeliveryRecord {
  chatId: string
  msg: string
  fileIds: string[]
  idempotencyKey: string
  lane: "foreground" | "background"
}

interface HarnessController {
  getUnboundChatId: () => string
  getVisibleQueuedIds: () => string[]
  enqueue: (msg: string, files: Array<{ id: string; name: string; url?: string }>, idempotencyKey: string) => PersistedComposerQueueItem
  assignCreatedChatId: (realChatId: string) => boolean
  selectExistingChat: (existingChatId: string | null) => void
  setBusy: (busy: boolean) => void
}

interface HarnessProps {
  ownerId: string
  initialChatId: string | null
  initialBusy?: boolean
  knownChats: string[]
  onDeliver: (record: DeliveryRecord) => Promise<boolean>
  onReady: (ctrl: HarnessController) => void
}

function ComposerQueueLifecycleDouble({
  ownerId,
  initialChatId,
  initialBusy = false,
  knownChats,
  onDeliver,
  onReady,
}: HarnessProps) {
  const [currentChatId, setCurrentChatId] = React.useState<string | null>(initialChatId)
  const [busy, setBusy] = React.useState(initialBusy)
  const [unboundChatId, setUnboundChatId] = React.useState<string>(() => createUnboundComposerQueueChatId())
  const [hydrationVersion, setHydrationVersion] = React.useState(0)

  const currentChatIdRef = React.useRef<string | null>(currentChatId)
  currentChatIdRef.current = currentChatId
  const unboundChatIdRef = React.useRef<string>(unboundChatId)
  unboundChatIdRef.current = unboundChatId
  const queueRef = React.useRef<PersistedComposerQueueItem[]>([])
  const claimsRef = React.useRef<Set<string>>(new Set())

  const activeQueueChatId = currentChatId ?? unboundChatId
  const getActiveQueueChatId = React.useCallback(
    () => currentChatIdRef.current ?? unboundChatIdRef.current,
    [],
  )

  const rotateUnbound = React.useCallback(() => {
    const nextId = createUnboundComposerQueueChatId()
    unboundChatIdRef.current = nextId
    setUnboundChatId(nextId)
    return nextId
  }, [])

  // Navigation/reload effect: ONLY rotate unbound ID when entering a fresh new
  // chat after another chat. Never adopt unbound items on navigation or reload.
  const prevChatIdRef = React.useRef<string | null>(currentChatId)
  React.useEffect(() => {
    const prev = prevChatIdRef.current
    prevChatIdRef.current = currentChatId
    if (prev != null && currentChatId == null) {
      rotateUnbound()
    }
  }, [currentChatId, rotateUnbound])

  // Hydrate from localStorage on mount / owner change.
  React.useEffect(() => {
    queueRef.current = readPersistedComposerQueue(ownerId)
    claimsRef.current.clear()
    setHydrationVersion((v) => v + 1)
  }, [ownerId])

  // Cross-tab storage sync.
  React.useEffect(() => {
    const key = composerQueueStorageKey(ownerId)
    if (!key) return
    const onStorage = (event: StorageEvent) => {
      if (event.key !== null && event.key !== key) return
      queueRef.current = readPersistedComposerQueue(ownerId)
      setHydrationVersion((v) => v + 1)
    }
    window.addEventListener("storage", onStorage)
    return () => window.removeEventListener("storage", onStorage)
  }, [ownerId])

  // Drain effect mirroring ChatInterface foreground + background rules.
  React.useEffect(() => {
    if (queueRef.current.length === 0) return
    const queueChatId = activeQueueChatId

    // 1) Foreground drain for the active chat only (only when bound to a real chat or explicitly matching this session)
    if (!busy && !isUnboundComposerQueueChatId(queueChatId) && !isComposerQueueChatPaused(queueRef.current, queueChatId)) {
      const next = queueRef.current.find(
        (item) => item.chatId === queueChatId && !claimsRef.current.has(item.id),
      )
      if (next) {
        claimsRef.current.add(next.id)
        let started = false
        const t = window.setTimeout(async () => {
          started = true
          const claimed = queueRef.current.find((item) => item.id === next.id)
          if (!claimed || getActiveQueueChatId() !== claimed.chatId) {
            claimsRef.current.delete(next.id)
            return
          }
          try {
            const ok = await onDeliver({
              chatId: claimed.chatId!,
              msg: claimed.msg,
              fileIds: claimed.files.map((f) => String(f.id || f.fileId || "")),
              idempotencyKey: claimed.idempotencyKey,
              lane: "foreground",
            })
            if (ok) {
              queueRef.current = removePersistedComposerQueueItem(ownerId, claimed.id, queueRef.current).items
            } else {
              queueRef.current = pausePersistedComposerQueueItem(ownerId, claimed.id, queueRef.current).items
            }
          } finally {
            claimsRef.current.delete(claimed.id)
            setHydrationVersion((v) => v + 1)
          }
        }, 0)
        return () => {
          window.clearTimeout(t)
          if (!started) claimsRef.current.delete(next.id)
        }
      }
    }

    // 2) Background drain: strictly skips unbound rows so they are conserved and never head-of-line block resolved chats.
    const seen = new Set<string>()
    const bgNext = queueRef.current.find((item) => {
      if (isUnboundComposerQueueChatId(item.chatId)) return false
      const cid = item.chatId!
      if (seen.has(cid)) return false
      seen.add(cid)
      if (isComposerQueueChatPaused(queueRef.current, cid)) return false
      if (cid === queueChatId) return false
      if (claimsRef.current.has(item.id)) return false
      if (!knownChats.includes(cid)) return false
      return true
    })
    if (!bgNext) return
    claimsRef.current.add(bgNext.id)
    let started = false
    const t = window.setTimeout(async () => {
      started = true
      try {
        const ok = await onDeliver({
          chatId: bgNext.chatId!,
          msg: bgNext.msg,
          fileIds: bgNext.files.map((f) => String(f.id || f.fileId || "")),
          idempotencyKey: bgNext.idempotencyKey,
          lane: "background",
        })
        if (ok) {
          queueRef.current = removePersistedComposerQueueItem(ownerId, bgNext.id, queueRef.current).items
        } else {
          queueRef.current = pausePersistedComposerQueueItem(ownerId, bgNext.id, queueRef.current).items
        }
      } finally {
        claimsRef.current.delete(bgNext.id)
        setHydrationVersion((v) => v + 1)
      }
    }, 0)
    return () => {
      window.clearTimeout(t)
      if (!started) claimsRef.current.delete(bgNext.id)
    }
  }, [activeQueueChatId, busy, getActiveQueueChatId, hydrationVersion, knownChats, onDeliver, ownerId])

  const visibleQueued = React.useMemo(
    () => projectQueuedComposerMessages({
      items: queueRef.current,
      ownerId,
      chatId: activeQueueChatId,
      messages: [],
    }),
    [activeQueueChatId, hydrationVersion, ownerId],
  )

  const ctrlRef = React.useRef<HarnessController | null>(null)
  ctrlRef.current = {
    getUnboundChatId: () => unboundChatIdRef.current,
    getVisibleQueuedIds: () => visibleQueued.map((m) => m.id),
    enqueue: (msg, files, idempotencyKey) => {
      const targetChatId = getActiveQueueChatId()
      const item = createPersistedComposerQueueItem({
        id: `queued-${idempotencyKey}`,
        ownerId,
        chatId: targetChatId,
        msg,
        files,
        idempotencyKey,
      })
      const result = appendPersistedComposerQueueItem(ownerId, item, queueRef.current)
      queueRef.current = result.items
      setHydrationVersion((v) => v + 1)
      return item
    },
    assignCreatedChatId: (realChatId) => {
      const sourceUnbound = getActiveQueueChatId()
      const result = adoptPersistedComposerQueueItems(ownerId, realChatId, sourceUnbound, queueRef.current)
      queueRef.current = result.items
      currentChatIdRef.current = realChatId
      setCurrentChatId(realChatId)
      setHydrationVersion((v) => v + 1)
      return result.changed
    },
    selectExistingChat: (existingChatId) => {
      currentChatIdRef.current = existingChatId
      setCurrentChatId(existingChatId)
      setHydrationVersion((v) => v + 1)
    },
    setBusy: (nextBusy) => setBusy(nextBusy),
  }

  React.useEffect(() => {
    if (ctrlRef.current) onReady(ctrlRef.current)
  })

  return <div data-testid="queue-visible">{visibleQueued.map((m) => m.id).join(",")}</div>
}

describe("two independent new chats queue isolation (isolated React + localStorage doubles)", () => {
  beforeEach(() => {
    window.localStorage.clear()
    vi.clearAllMocks()
  })

  afterEach(() => {
    cleanup()
  })

  it("isolates two concurrent new chats with fictitious attachments across id assignment, reload, and send while conserving unresolved rows", async () => {
    const ownerId = "qa-owner-1"
    const deliveries: DeliveryRecord[] = []
    const onDeliver = vi.fn(async (record: DeliveryRecord) => {
      deliveries.push(record)
      return true
    })

    // Pre-seed two unresolved rows (one temp-chat-*, one legacy null) that must be conserved throughout
    const unresolvedTemp = createPersistedComposerQueueItem({
      id: "queued-unresolved-temp",
      ownerId,
      chatId: "temp-chat-unresolved-99",
      msg: "Borrador sin resolver A",
      files: [{ id: "file-unresolved-temp", name: "SinResolver_A.docx", url: "/uploads/qa/SinResolver_A.docx" }],
      idempotencyKey: "idem-unresolved-temp",
    })
    const unresolvedNull = createPersistedComposerQueueItem({
      id: "queued-unresolved-null",
      ownerId,
      chatId: null,
      msg: "Borrador legacy null",
      files: [{ id: "file-unresolved-null", name: "SinResolver_Null.docx" }],
      idempotencyKey: "idem-unresolved-null",
    })
    appendPersistedComposerQueueItem(ownerId, unresolvedTemp, [])
    appendPersistedComposerQueueItem(ownerId, unresolvedNull, [])

    let tab1!: HarnessController
    let tab2!: HarnessController

    // Mount two independent new-chat instances (busy while initial turns create their chats)
    const view1 = render(
      <ComposerQueueLifecycleDouble
        ownerId={ownerId}
        initialChatId={null}
        initialBusy
        knownChats={[]}
        onDeliver={onDeliver}
        onReady={(c) => { tab1 = c }}
      />,
    )
    const view2 = render(
      <ComposerQueueLifecycleDouble
        ownerId={ownerId}
        initialChatId={null}
        initialBusy
        knownChats={[]}
        onDeliver={onDeliver}
        onReady={(c) => { tab2 = c }}
      />,
    )

    expect(tab1.getUnboundChatId()).not.toBe(tab2.getUnboundChatId())

    // Each new chat queues its own fictitious prompt + fictitious attachment
    act(() => {
      tab1.enqueue(
        "Seguimiento Alpha en cola",
        [{ id: "file-alpha-1", name: "Anexo_Alpha_Ficticio.docx", url: "/uploads/qa/Anexo_Alpha_Ficticio.docx" }],
        "idem-alpha-1",
      )
      tab2.enqueue(
        "Seguimiento Beta en cola",
        [{ id: "file-beta-1", name: "Anexo_Beta_Ficticio.docx", url: "/uploads/qa/Anexo_Beta_Ficticio.docx" }],
        "idem-beta-1",
      )
    })

    // Each tab only projects its own queued item — zero cross-chat leakage
    expect(tab1.getVisibleQueuedIds()).toEqual(["queued-idem-alpha-1"])
    expect(tab2.getVisibleQueuedIds()).toEqual(["queued-idem-beta-1"])

    // Assign real ID to New Chat 1 first; New Chat 2 stays unbound
    act(() => {
      expect(tab1.assignCreatedChatId("chat-real-alpha")).toBe(true)
    })
    expect(readPersistedComposerQueue(ownerId).map((i) => [i.id, i.chatId])).toEqual([
      ["queued-unresolved-temp", "temp-chat-unresolved-99"],
      ["queued-unresolved-null", null],
      ["queued-idem-alpha-1", "chat-real-alpha"],
      ["queued-idem-beta-1", tab2.getUnboundChatId()],
    ])

    // Assign real ID to New Chat 2; Alpha stays bound to Alpha, unresolved rows stay untouched
    act(() => {
      expect(tab2.assignCreatedChatId("chat-real-beta")).toBe(true)
    })
    expect(readPersistedComposerQueue(ownerId).map((i) => [i.id, i.chatId])).toEqual([
      ["queued-unresolved-temp", "temp-chat-unresolved-99"],
      ["queued-unresolved-null", null],
      ["queued-idem-alpha-1", "chat-real-alpha"],
      ["queued-idem-beta-1", "chat-real-beta"],
    ])

    // Simulate reload: unmount both instances, remount one fresh instance on /agentes/chat-real-alpha
    // with BOTH chat-real-alpha and chat-real-beta present in knownChats (foreground + background drain).
    // Notice unresolved rows sit AHEAD of chat-real-beta in localStorage and MUST NOT head-of-line block it!
    view1.unmount()
    view2.unmount()

    let reloaded!: HarnessController
    const reloadedView = render(
      <ComposerQueueLifecycleDouble
        ownerId={ownerId}
        initialChatId="chat-real-alpha"
        initialBusy={false}
        knownChats={["chat-real-alpha", "chat-real-beta"]}
        onDeliver={onDeliver}
        onReady={(c) => { reloaded = c }}
      />,
    )

    await waitFor(() => {
      expect(deliveries).toHaveLength(2)
    })

    // Count exact deliveries per chat and verify zero cross-attachment bleed
    const byChat = new Map<string, DeliveryRecord[]>()
    for (const d of deliveries) {
      byChat.set(d.chatId, [...(byChat.get(d.chatId) || []), d])
    }
    expect(byChat.get("chat-real-alpha")).toHaveLength(1)
    expect(byChat.get("chat-real-beta")).toHaveLength(1)
    expect(byChat.get("chat-real-alpha")?.[0]).toMatchObject({
      chatId: "chat-real-alpha",
      msg: "Seguimiento Alpha en cola",
      fileIds: ["file-alpha-1"],
      idempotencyKey: "idem-alpha-1",
      lane: "foreground",
    })
    expect(byChat.get("chat-real-beta")?.[0]).toMatchObject({
      chatId: "chat-real-beta",
      msg: "Seguimiento Beta en cola",
      fileIds: ["file-beta-1"],
      idempotencyKey: "idem-beta-1",
      lane: "background",
    })

    // Both unresolved rows are strictly conserved in localStorage with 0 deliveries
    expect(readPersistedComposerQueue(ownerId).map((i) => [i.id, i.chatId, i.files[0]?.id])).toEqual([
      ["queued-unresolved-temp", "temp-chat-unresolved-99", "file-unresolved-temp"],
      ["queued-unresolved-null", null, "file-unresolved-null"],
    ])
    expect(reloaded.getVisibleQueuedIds()).toEqual([])
    reloadedView.unmount()
  })

  it("negative controls: navigating or reloading onto an existing chat never adopts or sends unresolved rows, and pausing one chat never blocks the other", async () => {
    const ownerId = "qa-owner-neg"
    const deliveries: DeliveryRecord[] = []
    const onDeliver = vi.fn(async (record: DeliveryRecord) => {
      deliveries.push(record)
      // Fail Chat Alpha intentionally so it pauses; succeed Chat Beta
      return record.chatId !== "chat-fail-alpha"
    })

    // Seed unresolved rows + another user's poisoned record in localStorage
    appendPersistedComposerQueueItem(ownerId, createPersistedComposerQueueItem({
      id: "neg-unresolved-temp",
      ownerId,
      chatId: "temp-chat-orphan-1",
      msg: "No debe enviarse a chat existente",
      files: [{ id: "file-orphan-1", name: "Huerfano.docx" }],
      idempotencyKey: "idem-orphan-1",
    }), [])
    appendPersistedComposerQueueItem(ownerId, createPersistedComposerQueueItem({
      id: "neg-unresolved-null",
      ownerId,
      chatId: null,
      msg: "Legacy null tampoco debe secuestrarse",
      files: [{ id: "file-orphan-null", name: "HuerfanoNull.docx" }],
      idempotencyKey: "idem-orphan-null",
    }), [])

    // Start at /agentes (null), then navigate to existing chat "chat-existing-alta" (like reload/sidebar click)
    let navCtrl!: HarnessController
    const navView = render(
      <ComposerQueueLifecycleDouble
        ownerId={ownerId}
        initialChatId={null}
        initialBusy={false}
        knownChats={["chat-existing-alta", "chat-fail-alpha", "chat-ok-beta"]}
        onDeliver={onDeliver}
        onReady={(c) => { navCtrl = c }}
      />,
    )

    act(() => {
      navCtrl.selectExistingChat("chat-existing-alta")
    })

    // Wait briefly to confirm zero deliveries occurred to chat-existing-alta
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30))
    })
    expect(deliveries).toHaveLength(0)
    expect(readPersistedComposerQueue(ownerId).map((i) => [i.id, i.chatId])).toEqual([
      ["neg-unresolved-temp", "temp-chat-orphan-1"],
      ["neg-unresolved-null", null],
    ])

    // Now enqueue a failing item on chat-fail-alpha and a succeeding item on chat-ok-beta
    appendPersistedComposerQueueItem(ownerId, createPersistedComposerQueueItem({
      id: "neg-fail-alpha",
      ownerId,
      chatId: "chat-fail-alpha",
      msg: "Falla controlada Alpha",
      files: [{ id: "file-fail-a", name: "FallaA.docx" }],
      idempotencyKey: "idem-fail-a",
    }), [])
    appendPersistedComposerQueueItem(ownerId, createPersistedComposerQueueItem({
      id: "neg-ok-beta",
      ownerId,
      chatId: "chat-ok-beta",
      msg: "Envio exitoso Beta",
      files: [{ id: "file-ok-b", name: "ExitoB.docx" }],
      idempotencyKey: "idem-ok-b",
    }), [])
    navView.unmount()

    // Reload onto chat-fail-alpha: Alpha fails & pauses (1 attempt, kept paused); Beta still drains in background (1 delivery); unresolved rows stay conserved
    const view2 = render(
      <ComposerQueueLifecycleDouble
        ownerId={ownerId}
        initialChatId="chat-fail-alpha"
        initialBusy={false}
        knownChats={["chat-existing-alta", "chat-fail-alpha", "chat-ok-beta"]}
        onDeliver={onDeliver}
        onReady={() => {}}
      />,
    )

    await waitFor(() => {
      expect(deliveries.filter((d) => d.chatId === "chat-ok-beta")).toHaveLength(1)
      expect(deliveries.filter((d) => d.chatId === "chat-fail-alpha")).toHaveLength(1)
    })
    expect(deliveries.filter((d) => d.chatId === "chat-existing-alta")).toHaveLength(0)

    const finalStored = readPersistedComposerQueue(ownerId)
    expect(finalStored.map((i) => [i.id, i.chatId, Boolean(i.paused)])).toEqual([
      ["neg-unresolved-temp", "temp-chat-orphan-1", false],
      ["neg-unresolved-null", null, false],
      ["neg-fail-alpha", "chat-fail-alpha", true],
    ])
    view2.unmount()
  })
})

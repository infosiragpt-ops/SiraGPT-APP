import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import { type ReaderProjectIds, useReviewedReadings } from "@/hooks/use-reviewed-readings"
import { addQuote, captureReading, freshNotebook, quotedText, storeReading } from "@/lib/chat/reader-notebook"
import { newReaderSession, resumeReading } from "@/lib/chat/reader-tabs"
import { invalidateAuthSession } from "@/lib/authenticated-fetch"

afterEach(cleanup)

type Visit = { owner: string; chat: string } & ReaderProjectIds
const scope: Visit = { owner: "reader", chat: "alpha", projectId: "files", relatedProjectId: "files", workspaceId: "editor" }

function prepare(initialProps: Visit = scope) {
  const page = { kind: "page" as const, url: "https://example.org/sun", title: "Atlas",
    domain: "example.org", text: "Energía solar", truncated: false }
  const reading = captureReading(page.url, page, Date.now())
  const book = addQuote(storeReading(freshNotebook(), reading),
    { reading, index: 0, from: 8, to: 13, note: "Apunte privado" })
  const session = resumeReading(newReaderSession(), [{ request: { kind: "page", value: page.url }, data: page }], 0)
  const snapshot = { selected: [page], book, view: { session, review: false, comparisonStates: {}, scroll: new WeakMap() } }
  const mounted = renderHook(({ owner, chat, ...projects }: Visit) =>
    useReviewedReadings(owner, chat, projects), { initialProps })
  // The reader unmounts when the coding panel takes its place.
  mounted.result.current.pauseRef.current = () => snapshot
  act(() => mounted.result.current.pause())
  mounted.result.current.pauseRef.current = null
  return { ...mounted, snapshot }
}

it.each(["editor", null])("keeps the page, quote and note for the same conversation with workspace %s", workspaceId => {
  const { result, rerender, snapshot } = prepare({ ...scope, workspaceId })
  rerender({ ...scope, workspaceId })
  const held = result.current
  expect(held.readings).toBe(snapshot)
  expect(quotedText(held.readings!.book.quotes[0])).toBe("solar")
  expect(held.readings!.book.quotes[0].note).toBe("Apunte privado")
  expect(held.readings!.view?.session.tabs[0].history.entries[0].data).toBe(snapshot.selected[0])
  act(() => held.consume())
  rerender({ ...scope, workspaceId })
  expect(result.current.readings).toBeUndefined()
})

it("recognizes the same chat project whether supplied by id, relation or both", () => {
  const { result, rerender, snapshot } = prepare({ ...scope, relatedProjectId: undefined })
  rerender({ ...scope, projectId: null })
  expect(result.current.readings).toBe(snapshot)
  rerender(scope)
  expect(result.current.readings).toBe(snapshot)
})

it("does not capture an ambiguous project, even if its ids agree later", () => {
  const { result, rerender } = prepare({ ...scope, relatedProjectId: "other" })
  expect(result.current.readings).toBeUndefined()
  rerender(scope)
  expect(result.current.readings).toBeUndefined()
})

it.each(["owner", "chat", "project", "conflict", "workspaceId", "session"] as const)(
  "forgets the paused notebook after %s changes, even on return", change => {
    const { result, rerender, snapshot } = prepare()
    expect(result.current.readings).toBe(snapshot)
    if (change === "session") act(() => invalidateAuthSession())
    else if (change === "project") rerender({ ...scope, projectId: "other", relatedProjectId: "other" })
    else if (change === "conflict") rerender({ ...scope, relatedProjectId: "other" })
    else rerender({ ...scope, [change]: "other" })
    expect(result.current.readings).toBeUndefined()
    rerender(scope)
    expect(result.current.readings).toBeUndefined()
  })

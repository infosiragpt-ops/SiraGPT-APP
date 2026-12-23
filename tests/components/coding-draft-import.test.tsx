import { act, fireEvent, screen, waitFor } from "@testing-library/react"
import { webcrypto, createHash } from "node:crypto"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { render } from "./coding-i18n"
import { CodingDraftImport } from "@/components/agentes/coding-draft-import"
import { invalidateAuthSession } from "@/lib/authenticated-fetch"
import { downloadDrafts, reviewDraft } from "@/lib/agentes-coding/draft-patch"

const read = vi.hoisted(() => vi.fn())
vi.mock("@/lib/codex/api/projects", () => ({ projectsCodexApi: { readEditorFile: read } }))

const path = "example.ts"
const content = "const total = 5\n"
const revision = createHash("sha256").update(content).digest("hex")
const file = { path, content, revision, truncated: false, readOnly: false, ok: true, sizeBytes: content.length }
const stage = vi.fn()
const check = () => screen.getByTestId("draft-import-confirm")

function view({ scope = "one", id = "project", files = [{ path }], busy = false } = {}) {
  return <CodingDraftImport id={id} busy={busy} files={files}
    workspace={{ scope, tabs: [] }} onStage={stage} />
}

async function preview() {
  const app = render(view())
  fireEvent.click(screen.getByTestId("draft-import-open"))
  const patch = await reviewDraft({ path, revision, original: content, text: "const total = 9\n" })
  if ("issue" in patch) throw Error(patch.issue)
  const bytes = new TextEncoder().encode(downloadDrafts([patch]))
  fireEvent.change(screen.getByTestId("draft-import-file"), {
    target: { files: [{ name: "local.patch", size: bytes.length, arrayBuffer: async () => bytes.buffer }] },
  })
  await screen.findByRole("checkbox", { name: "Incluir " + path })
  fireEvent.click(check())
  await screen.findByText("+const total = 9")
  expect(read).toHaveBeenCalledTimes(1)
  expect(stage).not.toHaveBeenCalled()
  return app
}

function delayNextRead() {
  let release!: () => void
  const promise = new Promise<typeof file>(resolve => { release = () => resolve(file) })
  read.mockImplementationOnce(() => promise)
  fireEvent.click(check())
  expect(read).toHaveBeenCalledTimes(2)
  return { release, signal: read.mock.calls[1][2] as AbortSignal }
}

beforeEach(() => {
  vi.stubGlobal("crypto", webcrypto)
  read.mockResolvedValue(file)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe("confirming an import", () => {
  it("drops the preview and late editor response on an account change", async () => {
    await preview()
    const { release, signal } = delayNextRead()
    act(() => invalidateAuthSession())
    expect(signal.aborted).toBe(true)
    await act(async () => release())
    await waitFor(() => expect(screen.queryByTestId("draft-import")).toBeNull())
    fireEvent.click(screen.getByTestId("draft-import-open"))
    expect(screen.queryByText("+const total = 9")).toBeNull()
    expect(screen.queryByRole("checkbox")).toBeNull()
    expect(stage).not.toHaveBeenCalled()
  })

  it.each([{ scope: "two" }, { id: "another" }, { files: [] }, { busy: true }])(
    "cannot stage a late response after %j", async change => {
      const { rerender } = await preview()
      const { release } = delayNextRead()
      rerender(view(change))
      await act(async () => release())
      expect(await screen.findByRole("alert")).toHaveTextContent("Algún archivo cambió")
      expect(stage).not.toHaveBeenCalled()
    },
  )

  it("shows an actionable error after a lost read and stages only the explicit retry", async () => {
    await preview()
    read.mockRejectedValueOnce(new Error("transport unavailable"))
    fireEvent.click(check())
    const warning = await screen.findByRole("alert")
    expect(warning).not.toHaveTextContent("transport unavailable")
    expect(stage).not.toHaveBeenCalled()
    fireEvent.click(check())
    await screen.findByText("+const total = 9")
    fireEvent.click(check())
    await waitFor(() => expect(stage).toHaveBeenCalledTimes(1))
    expect(read).toHaveBeenCalledTimes(4)
    expect(stage.mock.calls[0][0].files[0].after).toBe("const total = 9\n")
  })
})

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { MessageActionRail } from "@/components/MessageActionRail"
import { reviewedSaveOutcome } from "@/lib/chat/review-memory"

const { add, refresh, owner, toast } = vi.hoisted(() => ({
  add: vi.fn(), refresh: vi.fn(), owner: { id: "ada" }, toast: vi.fn()
}))
vi.mock("@/lib/api", () => ({ apiClient: { addMemoryEntry: add } }))
vi.mock("@/lib/chat/use-memory-status", () => ({ refreshMemoryStatus: refresh }))
vi.mock("@/lib/auth-context-integrated", () => ({ useAuth: () => ({ user: owner }) }))
vi.mock("sonner", () => ({ toast: { success: toast } }))
vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }))
afterEach(() => { cleanup(); vi.resetAllMocks(); owner.id = "ada" })

const content = "Cada viernes,    comparar con el informe anterior."
const text = "Cada viernes, comparar con el informe anterior."
const input = { messageId: "m1", chatId: "c1", content, remember: { owner: "ada", label: "Recordar esto" } }
const response = { entry: { id: "e1", text, category: "knowledge" }, created: true }
const button = () => screen.getByRole("button", { name: "rememberTitle" })

async function menu() {
  fireEvent.keyDown(screen.getByRole("button", { name: "Más acciones" }), { key: "Enter" })
  fireEvent.click(await screen.findByRole("menuitem", { name: "Recordar esto" }, { timeout: 1500 }))
}
async function open() {
  await menu()
  await screen.findByRole("dialog", { name: "rememberTitle" })
}

it("requires a confirmation and guards a second click before the server responds", async () => {
  const onTelemetry = vi.fn()
  render(<MessageActionRail {...input} onTelemetry={onTelemetry} />)
  let complete!: (result: typeof response) => void
  add.mockReturnValue(new Promise(resolve => { complete = resolve }))
  await open()
  expect(add).not.toHaveBeenCalled()
  expect(onTelemetry).not.toHaveBeenCalled()
  const save = button()
  fireEvent.click(save)
  fireEvent.click(save)
  expect(add).toHaveBeenCalledTimes(1)
  expect(add).toHaveBeenCalledWith(text, "knowledge", "ada")
  expect(refresh).not.toHaveBeenCalled()
  await act(async () => { complete(response) })
  expect(refresh).toHaveBeenCalledWith("ada", { invalidate: true })
  expect(toast).toHaveBeenCalledWith("added")
  expect(screen.queryByRole("dialog")).toBeNull()
  expect(onTelemetry).toHaveBeenCalledWith(expect.objectContaining({ clicked_action: "remember", success: true }))
  expect(JSON.stringify(onTelemetry.mock.calls)).not.toContain("viernes")
})

it.each([
  ["account", { remember: { owner: "bob", label: "Recordar esto" } }],
  ["thread", { chatId: "c2" }], ["message", { messageId: "m2" }],
  ["content", { content: "Respuesta regenerada" }], ["stream", { isStreaming: true }],
] as const)("discards an unconfirmed note if %s changes, even on returning", async (_, other) => {
  const { rerender } = render(<MessageActionRail {...input} />)
  await open()
  rerender(<MessageActionRail {...input} {...other} />)
  expect(screen.queryByRole("dialog")).toBeNull()
  rerender(<MessageActionRail {...input} />)
  expect(screen.queryByRole("dialog")).toBeNull()
  expect(add).not.toHaveBeenCalled()
})

it("unlocks an unconfirmed save without dropping the draft, replaying or claiming a result", async () => {
  const onTelemetry = vi.fn()
  render(<MessageActionRail {...input} onTelemetry={onTelemetry} />)
  add.mockRejectedValueOnce({ status: 408, code: "memory_write_unconfirmed" })
  await open()
  fireEvent.click(button())
  expect((await screen.findByRole("alert")).textContent).toContain("saveError")
  const draft = screen.getByRole("textbox", { name: "rememberText" }) as HTMLTextAreaElement
  expect(draft.disabled).toBe(false)
  expect(draft.value).toBe(text)
  fireEvent.click(screen.getByRole("button", { name: "rememberCancel" }))
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  expect(add).toHaveBeenCalledTimes(1)
  expect(toast).not.toHaveBeenCalled()
  expect(refresh).not.toHaveBeenCalled()
})

it("rejects stale memoized props when the live user differs", async () => {
  owner.id = "bob"
  render(<MessageActionRail {...input} />)
  await menu()
  expect(screen.queryByRole("dialog")).toBeNull()
  expect(screen.queryByText(text)).toBeNull()
  expect(add).not.toHaveBeenCalled()
})

it("redacts provider errors, keeps the draft, validates the receipt and handles a duplicate", async () => {
  const onTelemetry = vi.fn()
  render(<MessageActionRail {...input} onTelemetry={onTelemetry} />)
  add.mockRejectedValueOnce({ code: "memory_text_looks_like_secret", message: "Confidencial" })
    .mockRejectedValueOnce({ code: "Confidencial", message: "Confidencial" })
    .mockResolvedValueOnce({ ...response, entry: { ...response.entry, text: "otra cosa" } })
    .mockResolvedValueOnce({ ...response, created: false })
  await open()
  for (const [index, reason] of ["sensitive", "saveError", "saveError"].entries()) {
    fireEvent.click(button())
    await waitFor(() => expect(onTelemetry).toHaveBeenCalledTimes(index + 1))
    expect((await screen.findByRole("alert")).textContent).toContain(reason)
    expect(screen.queryByText(/Confidencial/)).toBeNull()
    expect(toast).not.toHaveBeenCalled()
    expect(refresh).not.toHaveBeenCalled()
    expect(JSON.stringify(onTelemetry.mock.calls)).not.toMatch(/Confidencial|viernes/)
    expect((screen.getByRole("textbox", { name: "rememberText" }) as HTMLTextAreaElement).value).toBe(text)
  }
  fireEvent.click(button())
  await waitFor(() => expect(toast).toHaveBeenCalledWith("alreadySaved"))
  expect(refresh).toHaveBeenCalledTimes(1)
})

it("ignores a late successful request in another thread", async () => {
  let complete!: (result: typeof response) => void
  const { rerender } = render(<MessageActionRail {...input} onTelemetry={vi.fn()} />)
  add.mockReturnValue(new Promise(resolve => { complete = resolve }))
  await open()
  fireEvent.click(button())
  rerender(<MessageActionRail {...input} chatId="c2" />)
  expect(screen.queryByRole("dialog")).toBeNull()
  await act(async () => { complete(response) })
  expect(toast).not.toHaveBeenCalled()
  expect(add).toHaveBeenCalledTimes(1)
  expect(refresh).toHaveBeenCalledWith("ada", { invalidate: true })
})

it("confirms the retained topic only for an explicit acknowledgement of the exact saved link", async () => {
  const url = "https://docs.example.org/Notas"
  const entry = { id: "e1", text: url, category: "work", source: "manual" }
  const receipt = { entry, created: false, bookmarkPreserved: true }
  add.mockResolvedValueOnce({ entry, created: false })
    .mockResolvedValueOnce({ ...receipt, entry: { ...entry, text: url.toLowerCase() } })
    .mockResolvedValueOnce(receipt)
  const onTelemetry = vi.fn()
  render(<MessageActionRail {...input} content={url} onTelemetry={onTelemetry} />)
  await open()
  for (const call of [1, 2]) {
    fireEvent.click(button())
    await waitFor(() => expect(onTelemetry).toHaveBeenCalledTimes(call))
    expect((await screen.findByRole("alert")).textContent).toContain("saveError")
    expect((screen.getByRole("textbox", { name: "rememberText" }) as HTMLTextAreaElement).value).toBe(url)
    expect(refresh).not.toHaveBeenCalled()
    expect(toast).not.toHaveBeenCalled()
  }
  fireEvent.click(button())
  await waitFor(() => expect(toast).toHaveBeenCalledWith("bookmarkPreserved"))
  expect(toast).toHaveBeenCalledTimes(1)
  expect(add).toHaveBeenLastCalledWith(url, "knowledge", "ada")
  expect(refresh).toHaveBeenCalledTimes(1)
  expect(refresh).toHaveBeenCalledWith("ada", { invalidate: true })
  expect(screen.queryByRole("dialog")).toBeNull()
})

it("rejects a forged bookmark acknowledgement for private links, prose, automatic memories and new entries", () => {
  const url = "https://docs.example.org/Notas"
  const entry = { id: "e1", text: url, category: "work", source: "manual" }
  const receipt = { entry, created: false, bookmarkPreserved: true }
  for (const text of ["Solo texto", "http://localhost/privado", url + "#detalle", url + "?code=test", url + " nota"]) {
    expect(() => reviewedSaveOutcome(text, "personal", { ...receipt, entry: { ...entry, text } })).toThrow("invalid_receipt")
  }
  for (const bad of [
    { ...receipt, created: true }, { ...receipt, entry: { ...entry, source: "auto" } },
    { ...receipt, entry: { ...entry, category: "personal" } }, { ...receipt, entry: { ...entry, id: "" } },
  ]) expect(() => reviewedSaveOutcome(url, "personal", bad)).toThrow("invalid_receipt")
  expect(() => reviewedSaveOutcome(url, "work", receipt)).toThrow("invalid_receipt")
})

it.each([
  ["El depósito está cerrado", "EL DEPOSITO ESTA CERRADO", true],
  ["https://example.org/File", "https://example.org/file", false],
])("checks duplicate receipts using the vault identity rules for %s", async (content, saved, valid) => {
  render(<MessageActionRail {...input} content={content} onTelemetry={vi.fn()} />)
  add.mockResolvedValueOnce({ entry: { ...response.entry, text: saved }, created: false })
  await open()
  fireEvent.click(button())
  if (valid) {
    await waitFor(() => expect(toast).toHaveBeenCalledWith("alreadySaved"))
    expect(screen.queryByRole("dialog")).toBeNull()
  } else {
    expect((await screen.findByRole("alert")).textContent).toContain("saveError")
    expect(refresh).not.toHaveBeenCalled()
  }
})

it("uses native selection events, including repeated text, and revalidates before copying", async () => {
  const content = "Luz solar. " + "Texto de relleno ".repeat(50) + "Luz solar. Final."
  render(<MessageActionRail {...input} content={content} />)
  await open()
  const node = screen.getByRole("textbox", { name: "rememberSource" }) as HTMLTextAreaElement
  const draft = screen.getByRole("textbox", { name: "rememberText" }) as HTMLTextAreaElement
  const use = screen.getByRole("button", { name: "rememberUse" }) as HTMLButtonElement
  expect(use.disabled).toBe(true)
  node.setSelectionRange(content.lastIndexOf("Luz"), content.length)
  fireEvent(node, new Event("selectionchange"))
  expect(use.disabled).toBe(false)
  node.setSelectionRange(0, 10)
  fireEvent.click(use)
  expect(draft.value).toBe("")
  fireEvent(node, new Event("select"))
  fireEvent.click(use)
  expect(draft.value).toBe("Luz solar.")
  expect(add).not.toHaveBeenCalled()
})

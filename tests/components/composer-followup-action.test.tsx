import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { ChatComposerPrimaryAction } from "@/components/chat/ChatComposerSurface"
import { TooltipProvider } from "@/components/ui/tooltip"

afterEach(cleanup)
function setup(overrides = {}) {
  const props = { input: "", hasAttachment: false, requiresPromptBeforePrimarySend: false,
    busy: false, isStopButtonVisible: true, pendingStop: false, isCurrentChatStreaming: true,
    onSend: vi.fn(), onStop: vi.fn(), ...overrides }
  render(<TooltipProvider><ChatComposerPrimaryAction {...props} /></TooltipProvider>)
  return props
}
describe("sending follow-ups during work", () => {
  it.each([
    { hasAttachment: true, requiresPromptBeforePrimarySend: true },
    { input: "Editar", holdLabel: "Reintentar lectura" },
    { input: "Editar", busy: true, holdLabel: "Leyendo" },
  ])("requires a media prompt and ready files before the first send", state => {
    const props = setup({ ...state, isStopButtonVisible: false, isCurrentChatStreaming: false })
    const send = screen.getByRole("button")
    expect(send).toBeDisabled()
    fireEvent.click(send)
    expect(props.onSend).not.toHaveBeenCalled()
  })
  it("sends the new instruction without stopping the ongoing task", () => {
    const props = setup({ input: "Usa también el segundo documento" })
    fireEvent.click(screen.getByRole("button", { name: "Enviar mensaje · se procesa en orden" }))
    expect(props.onSend).toHaveBeenCalledOnce()
    expect(props.onStop).not.toHaveBeenCalled()
  })
  it("accepts an attachment-only follow-up", () => {
    const props = setup({ hasAttachment: true })
    fireEvent.click(screen.getByRole("button", { name: "Enviar mensaje · se procesa en orden" }))
    expect(props.onSend).toHaveBeenCalledOnce()
    expect(props.onStop).not.toHaveBeenCalled()
  })
  it("keeps Stop available when there is no new instruction", () => {
    const props = setup()
    fireEvent.click(screen.getByRole("button", { name: "Detener generación" }))
    expect(props.onStop).toHaveBeenCalledOnce()
    expect(props.onSend).not.toHaveBeenCalled()
  })
  it.each([{ input: "Borrador" }, { hasAttachment: true }])("lets Stop cancel work without submitting %o", draft => {
    const props = setup(draft)
    expect(screen.getByRole("button", { name: /Enviar mensaje/ })).toBeEnabled()
    fireEvent.click(screen.getByRole("button", { name: "Detener generación" }))
    expect(props.onStop).toHaveBeenCalledOnce()
    expect(props.onSend).not.toHaveBeenCalled()
  })
  it("ignores another Stop while cancellation is pending and still allows queueing", () => {
    const props = setup({ input: "Espera tu turno", pendingStop: true })
    const stop = screen.getByRole("button", { name: "Detener generación" })
    expect(stop).toBeDisabled()
    fireEvent.click(stop)
    fireEvent.click(screen.getByRole("button", { name: /Enviar mensaje/ }))
    expect(props.onStop).not.toHaveBeenCalled()
    expect(props.onSend).toHaveBeenCalledOnce()
  })
  it.each([true, false])("keeps Stop usable and holds the next send even with text while busy=%s", busy => {
    const holdLabel = busy ? "Leyendo documentos" : "Reintenta o quita el archivo"
    const props = setup({ hasAttachment: true, input: "Segundo informe", busy, holdLabel })
    const send = screen.getByRole("button", { name: holdLabel })
    expect(send).toBeDisabled()
    expect(send).toHaveAttribute("aria-busy", String(busy))
    fireEvent.click(send)
    fireEvent.click(screen.getByRole("button", { name: "Detener generación" }))
    expect(props.onStop).toHaveBeenCalledOnce()
    expect(props.onSend).not.toHaveBeenCalled()
  })
  it.each([false, true])("ignores the continuation of a pointer double-click, including after Send becomes Stop (%s)", running => {
    const props = setup({ input: "Pregunta", isStopButtonVisible: running })
    const send = screen.getByRole("button", { name: /Enviar/ })
    fireEvent.click(send, { detail: 1 })
    fireEvent.click(send, { detail: 2 })
    expect(props.onSend).toHaveBeenCalledOnce()
    if (!running) return
    const stop = screen.getByRole("button", { name: "Detener generación" })
    fireEvent.click(stop, { detail: 2 })
    expect(props.onStop).not.toHaveBeenCalled()
    // A fresh gesture and keyboard activation remain immediate.
    fireEvent.click(stop, { detail: 1 })
    fireEvent.click(stop, { detail: 0 })
    expect(props.onStop).toHaveBeenCalledTimes(2)
  })
  it("does not send an attachment before its upload completes", () => {
    setup({ hasAttachment: true, busy: true })
    expect(screen.getByRole("button", { name: "Enviar mensaje · se procesa en orden" })).toBeDisabled()
  })
})

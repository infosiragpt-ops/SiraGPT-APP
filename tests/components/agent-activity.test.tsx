import * as React from "react"
import { act, cleanup, fireEvent, render } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { NextIntlClientProvider } from "next-intl"
import es from "../../messages/es.json"
import en from "../../messages/en.json"
import AgentTrace from "@/components/agent-trace"
import { extractAgentTrace } from "@/lib/chat/agent-trace-events"

const get = vi.hoisted(() => vi.fn())
vi.mock("@/lib/api", () => ({ apiClient: { getAgentActivity: get } }))

const scope = { traceId: "fixture-turn", messageId: "answer", chatId: "room" }
const meta = {
  version: 1, traceId: scope.traceId, status: "completed", stepsOmitted: 3, toolCalls: 3,
  steps: [
    { type: "reasoning", stepIndex: 0, resultPreview: "private planning" },
    { type: "tool_call", stepIndex: 1, toolName: "web_search", status: "completed" },
  ],
}
const data = { ...scope, stepCount: 5, actions: [
  { stepIndex: 1, kind: "search", status: "completed" },
  { stepIndex: 3, kind: "verify", status: "denied", args: "private text" },
  { stepIndex: 4, kind: "edit", status: "completed", result: "private text" },
] }
const show = (patch = {}, chatId = scope.chatId, lang = "es") => (
  <NextIntlClientProvider locale={lang} messages={lang === "es" ? es : en} timeZone="America/Lima">
    <AgentTrace {...extractAgentTrace({ agentMetadata: { ...meta, ...patch } })} messageId={scope.messageId} chatId={chatId} />
  </NextIntlClientProvider>
)
afterEach(() => {
  cleanup()
  get.mockReset()
})

describe("read-only activity review", () => {
  it("combines action type and status on Coding work and hides details of an unrelated category", () => {
    const steps = ["project_read", "project_write", "sandbox_patch", "project_exec", "verify_visual", "unknown_private_name"]
      .map((toolName, stepIndex) => ({
        stepIndex, toolName, type: "tool_call", status: stepIndex === 2 ? "denied" : "completed",
        args: "private-input", result: "private-result",
      }))
    const view = render(show({ stepsOmitted: 0, steps, toolCalls: 6 }))
    const toggle = view.getByRole("button", { name: "Actividad del agente" })
    expect(toggle.textContent).not.toContain("1 s")
    fireEvent.click(toggle)
    const filter = view.getByRole("combobox", { name: "Tipo de acción" })
    expect(filter.textContent).toContain("Editar archivos (2)")
    expect(filter.textContent).toContain("Otras acciones (1)")
    expect(view.container.textContent).not.toMatch(/private|project_|sandbox_patch|verify_visual/)
    fireEvent.change(filter, { target: { value: "edit" } })
    expect(view.container.textContent).toContain("2 acciones visibles")
    expect(view.container.textContent).toContain("Guardando cambios en el proyecto")
    expect(view.container.textContent).not.toContain("Leyendo un archivo del proyecto")
    fireEvent.click(view.getByRole("button", { name: /Denegadas/ }))
    expect(view.container.textContent).toContain("1 acción visible")
    expect(view.container.textContent).not.toContain("Guardando cambios en el proyecto")
    expect(view.container.textContent).toContain("Edición de archivos")
    fireEvent.change(filter, { target: { value: "verify" } })
    expect(view.container.textContent).toContain("Verificación")
    expect(view.container.textContent).not.toContain("Edición de archivos")
    expect(view.queryByRole("button", { name: /Denegadas/ })).toBeNull()
    expect(get).not.toHaveBeenCalled()
  })

  it("keeps the initial steps through an outage and rejects a mismatched message before a manual retry", async () => {
    get.mockRejectedValueOnce(new Error("private diagnostic")).mockResolvedValueOnce({ ...data, messageId: "other" }).mockResolvedValueOnce(data)
    const view = render(show())
    fireEvent.click(view.getByRole("button", { name: "Actividad del agente" }))
    expect(get).not.toHaveBeenCalled()
    const button = view.getByText("Ver todas las acciones")
    for (const expected of [1, 2]) {
      await act(async () => { fireEvent.click(button) })
      expect(get).toHaveBeenCalledTimes(expected)
      expect(view.getByRole("alert").textContent).toContain("Se conserva el resumen")
      expect(view.container.textContent).toContain("Buscando fuentes")
      expect(view.container.textContent).not.toMatch(/private|Verificación|Edición de archivos/)
    }
    await act(async () => { fireEvent.click(button) })
    expect(get).toHaveBeenCalledTimes(3)
    expect(get.mock.calls[2][0]).toEqual(scope)
    expect(view.container.textContent).toContain("Verificación")
    expect(view.container.textContent).toContain("Edición de archivos")
    expect(view.container.textContent).not.toMatch(/private|Ver todas las acciones/)
    fireEvent.click(view.getByRole("button", { name: /Denegadas/ }))
    expect(view.container.textContent).not.toContain("Edición de archivos")
    expect(view.container.textContent).toContain("Verificación")
    expect(get).toHaveBeenCalledTimes(3)
  })

  it.each(["close", "switch", "unmount"])("aborts the only in-flight request on %s and discards late data", async mode => {
    let resolve!: (result: unknown) => void
    get.mockImplementationOnce(() => new Promise(r => { resolve = r }))
    const view = render(show())
    const toggle = view.getByRole("button", { name: "Actividad del agente" })
    fireEvent.click(toggle)
    const button = view.getByText("Ver todas las acciones")
    fireEvent.click(button)
    fireEvent.click(button)
    expect(get).toHaveBeenCalledTimes(1)
    const signal = get.mock.calls[0][1] as AbortSignal
    expect(signal.aborted).toBe(false)
    if (mode === "close") fireEvent.click(toggle)
    else if (mode === "switch") view.rerender(show({}, "other"))
    else view.unmount()
    expect(signal.aborted).toBe(true)
    await act(async () => { resolve(data) })
    expect(view.container.textContent).not.toMatch(/Verificación|Edición de archivos/)
    if (mode === "switch") expect(view.getByText("Ver todas las acciones")).toBeTruthy()
  })

  it("shows a partial record with no unsafe request when an old row lacks a usable ID", () => {
    const view = render(show({ traceId: "invalid/trace" }))
    fireEvent.click(view.getByRole("button", { name: "Actividad del agente" }))
    expect(view.container.textContent).toContain("historial de acciones está resumido")
    expect(view.queryByText("Ver todas las acciones")).toBeNull()
    expect(get).not.toHaveBeenCalled()
  })

  it("supports a preview consisting only of non-action entries, without exposing them", async () => {
    const view = render(show({ steps: meta.steps.slice(0, 1), stepsOmitted: 4 }, scope.chatId, "en"))
    get.mockResolvedValueOnce(data)
    fireEvent.click(view.container.querySelector("button[aria-expanded]")!)
    await act(async () => { fireEvent.click(view.getByText("View all actions")) })
    expect(view.container.textContent).toContain("Source search")
    expect(view.container.textContent).toContain("File editing")
    expect(view.container.textContent).not.toContain("private")
  })

  it("filters already delivered actions with no history call", () => {
    const view = render(show({ stepsOmitted: 0, steps: [
      ...meta.steps,
      { type: "tool_call", stepIndex: 2, toolName: "read_file", status: "interrupted", isError: true },
      { type: "tool_call", stepIndex: 3, toolName: "verify_artifact", status: "error" },
    ] }))
    fireEvent.click(view.getByRole("button", { name: "Actividad del agente" }))
    fireEvent.click(view.getByRole("button", { name: /Interrumpidas/ }))
    expect(view.container.textContent).toContain("Interrumpido")
    expect(view.container.textContent).not.toContain("Buscando fuentes")
    expect(get).not.toHaveBeenCalled()
  })
})

describe("per-action measurements", () => {
  const button = "Descargar actividad en CSV"
  const times = "Tiempos por acción"
  it("only offers the report for a complete, verified trace and recomputes it after filtering", async () => {
    const view = render(show())
    fireEvent.click(view.getByRole("button", { name: "Actividad del agente" }))
    expect(view.queryByRole("button", { name: button })).toBeNull()
    expect(view.queryByRole("button", { name: times })).toBeNull()
    get.mockResolvedValueOnce({ ...data, actions: data.actions.slice(1) })
    get.mockResolvedValueOnce({ ...data, actions: data.actions.map((a, i) => ({ ...a, durationMs: i * 20 })) })
    const load = view.getByRole("button", { name: "Ver todas las acciones" })
    await act(async () => { fireEvent.click(load) })
    expect(view.queryByRole("button", { name: button })).toBeNull()
    await act(async () => { fireEvent.click(load) })
    expect(view.getByRole("button", { name: button })).toBeTruthy()
    fireEvent.click(view.getByRole("button", { name: times }))
    const graph = () => view.getByRole("region", { name: times })
    expect(graph().textContent).toContain("2 de 3 con tiempo registrado")
    expect(graph().textContent).toContain("40 ms")
    expect(graph().textContent).not.toMatch(/private|fixture-|tool_call|args|result/)
    fireEvent.click(view.getByRole("button", { name: /Denegadas/ }))
    expect(graph().textContent).toContain("1 de 1 con tiempo registrado")
    expect(graph().textContent).toContain("20 ms")
    expect(graph().textContent).not.toContain("40 ms")
    expect(get).toHaveBeenCalledTimes(2)
  })
  it("offers no download when the recorded action total is inconsistent", () => {
    const view = render(show({ stepsOmitted: 0, toolCalls: 9 }))
    fireEvent.click(view.getByRole("button", { name: "Actividad del agente" }))
    expect(view.queryByRole("button", { name: button })).toBeNull()
  })
  it("never synthesizes zero durations in a complete older turn without timing data", () => {
    const view = render(show({ stepsOmitted: 0, toolCalls: 1 }, scope.chatId, "en"))
    fireEvent.click(view.container.querySelector("button[aria-expanded]")!)
    expect(view.getByRole("button", { name: "Download activity as CSV" })).toBeTruthy()
    expect(view.queryByRole("button", { name: "Time per action" })).toBeNull()
    expect(get).not.toHaveBeenCalled()
  })
})

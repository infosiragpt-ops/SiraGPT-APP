import { describe, expect, it, beforeEach, vi } from "vitest"
import { invalidateAuthSession } from "@/lib/authenticated-fetch"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { extractChatDecisionRequest } from "@/lib/chat-work-status"
import { ChatDecisionPanel } from "@/components/chat/decision-panel"

const doubles = vi.hoisted(() => ({ review: vi.fn(), permission: vi.fn(), approval: vi.fn(), toast: vi.fn() }))
vi.mock("@/lib/api", () => ({ apiClient: { resolveAgentPermission: doubles.permission } }))
vi.mock("@/lib/agent-task-service", () => ({ agentTaskService: { resolveApproval: doubles.approval } }))
vi.mock("@/lib/codex/project-review-client", () => ({ readProjectReview: doubles.review }))
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }))
vi.mock("sonner", () => ({ toast: { error: doubles.toast } }))

const setup = (kind: "permission" | "approval", broken = false) => {
  const request = extractChatDecisionRequest(kind === "permission" ?
    { agentPermission: { permissionId: "permission-id", id: "call-id", name: "Exportar archivo" } } :
    { agentRun: { status: "waiting_approval", id: "real-task-id" } })!
  const reply = vi.fn()
  render(<ChatDecisionPanel request={broken ? { ...request, allowSkip: true, allowCustomReply: true } : request} onReply={reply} />)
  return { reply, request }
}

describe("explicit approvals", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    doubles.approval.mockResolvedValue({ ok: true })
    doubles.permission.mockResolvedValue({ ok: true })
  })
  it.each(["permission", "approval"] as const)("never defaults, skips or sends a %s on a shortcut", kind => {
    const { reply, request } = setup(kind, true)
    expect(request.allowSkip).toBe(false)
    expect(request.allowCustomReply).toBe(false)
    expect(request.questions[0].options.some(o => o.recommended)).toBe(false)
    expect(screen.queryByText(/Omitir|Algo más|Recomendado/)).toBeNull()
    const panel = screen.getByTestId("chat-decision-panel")
    for (const key of ["Escape", "1", "2", "Enter"]) fireEvent.keyDown(panel, { key })
    expect(doubles.permission).not.toHaveBeenCalled()
    expect(doubles.approval).not.toHaveBeenCalled()
    expect(reply).not.toHaveBeenCalled()
  })

  it("requires one explicit decision, ignores reentrancy and never submits a chat reply", async () => {
    const { reply } = setup("permission")
    const action = screen.getByRole("button", { name: /Denegar/ })
    fireEvent.click(action)
    fireEvent.click(action)
    await waitFor(() => expect(screen.queryByTestId("chat-decision-panel")).toBeNull())
    expect(doubles.permission).toHaveBeenCalledExactlyOnceWith("permission-id", "deny")
    expect(reply).not.toHaveBeenCalled()
  })
  it("keeps the decision visible when the service reports a failure", async () => {
    doubles.permission.mockResolvedValueOnce({ ok: false })
    setup("permission")
    fireEvent.click(screen.getByRole("button", { name: /Permitir ahora/ }))
    await waitFor(() => expect(doubles.toast).toHaveBeenCalled())
    expect(screen.getByTestId("chat-decision-panel")).toBeInTheDocument()
    expect(doubles.permission).toHaveBeenCalledTimes(1)
  })
  it("a waiting run without an id can never be approved through plain chat", () => {
    expect(extractChatDecisionRequest({ agentRun: { status: "waiting_approval" } })).toBeNull()
    expect(extractChatDecisionRequest({ agentPermission: { id: "only-call-id" } })).toBeNull()
  })
  it("still lets a user skip an ordinary clarification", () => {
    const request = extractChatDecisionRequest({ content: { clarifying_questions: ["¿Qué formato?"], options: ["Informe", "Lista"] } })!
    const reply = vi.fn()
    render(<ChatDecisionPanel request={request} onReply={reply} />)
    fireEvent.click(screen.getByLabelText("Omitir y continuar"))
    expect(reply).toHaveBeenCalledExactlyOnceWith("Informe")
    expect(doubles.permission).not.toHaveBeenCalled()
    expect(doubles.approval).not.toHaveBeenCalled()
  })
})

describe("live browser approvals", () => {
  const site = "https://atlas.example.org"
  function review(name: string, values: unknown) {
    return extractChatDecisionRequest({
      agentPermission: { name, permissionId: "live-review", allowChatScope: true,
        args: typeof values === "string" ? values : JSON.stringify(values) },
    })!
  }

  it("shows the exact proposed input as plain text and only submits the permission identifier", async () => {
    const text = "<b>Ciudad de prueba</b>  **71**"
    const request = review("computer_type", { site, text })
    doubles.permission.mockClear().mockResolvedValue({ ok: true })
    render(<ChatDecisionPanel request={request} onReply={vi.fn()} />)
    expect(screen.getByTestId("browser-input-preview").textContent).toBe(text)
    expect(screen.getByTestId("browser-input-preview").querySelector("b,strong")).toBeNull()
    expect(screen.getByTestId("decision-target")).toHaveTextContent(site)
    expect(screen.queryByText(/Permitir siempre/)).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole("button", { name: /Permitir ahora/ }))
    await waitFor(() => expect(doubles.permission).toHaveBeenCalledExactlyOnceWith("live-review", "allow"))
  })

  it("describes pointer and key actions without showing arbitrary payloads", () => {
    const click = review("computer_click", {
      site, x: 76, y: 23, button: "left", width: 450, height: 700, tabId: "active-tab", data: "Oculto",
    })
    expect(click.questions[0].text).toContain("76, 23")
    expect(click.browserPoint).toEqual({ x: 76, y: 23, width: 450, height: 700, tabId: "active-tab" })
    expect(JSON.stringify(click)).not.toContain("Oculto")
    const key = review("computer_keypress", { site, keys: ["Shift", "Enter"] })
    expect(key.questions[0].text).toContain("Shift + Enter")
    expect(key.questions[0].options.map(o => o.id)).toEqual(["allow", "deny"])
  })

  it("offers denial only for truncated, malformed, unbound or ambiguous browser requests", () => {
    for (const [name, args] of [
      ["computer_type", '{"text":"prueba"...'],
      ["computer_type", { text: "prueba" }],
      ["computer_type", { site: "https://127.0.0.1", text: "prueba" }],
      ["computer_type", { site: site + "/login?token=prueba", text: "prueba" }],
      ["computer_type", { site, text: "prueba\u202e" }],
      ["computer_type", { site, text: "prueba".repeat(500) }],
      ["computer_keypress", { site, keys: ["Control", "\nprueba"] }],
      ["computer_click", { site, x: 450, y: 15, width: 450, height: 600, button: "left", tabId: "tab" }],
    ] as const) {
      const request = review(name, args)
      expect(request.questions[0].options.map(o => o.id)).toEqual(["deny"])
      expect(JSON.stringify(request)).not.toContain("prueba")
    }
  })
})

describe("decisiones de proyecto al cambiar de conversación", () => {
  const permissionId = "6a854c38-d1b9-4656-9eaf-b0fe6289c360"
  const descriptor = { permissionId, chatId: "chat-1", projectId: "project-1", path: "app.js",
    revision: "a".repeat(64), output: "b".repeat(64), bytes: 13 }
  const mount = () => {
    const request = extractChatDecisionRequest({ chatId: descriptor.chatId, agentPermission: {
      name: "project_write", id: "write-one", permissionId, args: JSON.stringify(descriptor),
    } })!
    return render(<ChatDecisionPanel request={request} onReply={vi.fn()} />)
  }
  const allow = () => screen.getByRole("button", { name: /Permitir ahora/ })
  const deny = () => screen.getByRole("button", { name: /Denegar/ })
  beforeEach(() => {
    vi.clearAllMocks()
    doubles.review.mockResolvedValue({ before: "const x = 1", after: "const x = 2" })
    doubles.permission.mockResolvedValue({ ok: true, decision: "allow" })
  })

  it.each(["aceptada", "incierta", "cuenta"] as const)(
    "al regresar conserva un solo voto en vuelo y comprueba su respuesta (%s)", async outcome => {
      const ack = Promise.withResolvers<{ ok: boolean; decision: string }>()
      doubles.permission.mockReturnValueOnce(ack.promise)
      const initial = mount()
      await waitFor(() => expect(allow()).toBeEnabled())
      fireEvent.click(allow())
      initial.unmount()
      const returned = mount()
      await act(async () => {})
      fireEvent.click(allow())
      expect(doubles.permission).toHaveBeenCalledTimes(1)
      expect(doubles.permission).toHaveBeenCalledWith(permissionId, "allow", { singleDispatch: true })
      expect(doubles.review).toHaveBeenCalledTimes(1)
      expect(allow()).toBeDisabled()
      expect(deny()).toBeDisabled()
      expect(screen.getByText("Confirmando tu decisión…")).toHaveAttribute("role", "status")
      if (outcome === "cuenta") {
        returned.unmount()
        invalidateAuthSession()
        mount()
        await waitFor(() => expect(allow()).toBeEnabled())
        await act(async () => ack.resolve({ ok: true, decision: "allow" }))
        expect(allow()).toBeEnabled()
        expect(doubles.review).toHaveBeenCalledTimes(2)
        expect(doubles.permission).toHaveBeenCalledTimes(1)
        return
      }
      if (outcome === "aceptada") {
        await act(async () => ack.resolve({ ok: true, decision: "allow" }))
        expect(screen.queryByTestId("chat-decision-panel")).toBeNull()
      } else {
        await act(async () => ack.reject(new TypeError("respuesta perdida")))
        expect(screen.getByRole("alert")).toHaveTextContent("No se pudo confirmar tu decisión")
        expect(allow()).toBeDisabled()
        expect(deny()).toBeDisabled()
        expect(doubles.toast).not.toHaveBeenCalled()
        fireEvent.click(screen.getByText("Volver a verificar"))
        await waitFor(() => expect(allow()).toBeEnabled())
        expect(doubles.review).toHaveBeenCalledTimes(2)
      }
      expect(doubles.permission).toHaveBeenCalledTimes(1)
    },
  )

  it("una sesión terminada no puede actuar sobre una propuesta anterior", async () => {
    mount()
    await waitFor(() => expect(allow()).toBeEnabled())
    act(() => invalidateAuthSession())
    expect(screen.getByRole("alert")).toHaveTextContent("Cambió la sesión")
    expect(screen.queryByText("Volver a verificar")).toBeNull()
    expect(allow()).toBeDisabled()
    expect(deny()).toBeDisabled()
    expect(doubles.permission).not.toHaveBeenCalled()
  })

  it("exige otra revisión explícita tras un acuse inválido, sin repetir el permiso", async () => {
    doubles.permission.mockResolvedValueOnce({ ok: true, decision: "deny" })
    mount()
    await waitFor(() => expect(allow()).toBeEnabled())
    fireEvent.click(allow())
    expect(await screen.findByRole("alert")).toHaveTextContent("No se pudo confirmar tu decisión")
    expect(allow()).toBeDisabled()
    fireEvent.click(screen.getByText("Volver a verificar"))
    await waitFor(() => expect(allow()).toBeEnabled())
    expect(doubles.permission).toHaveBeenCalledTimes(1)
    fireEvent.click(allow())
    await waitFor(() => expect(screen.queryByTestId("chat-decision-panel")).toBeNull())
    expect(doubles.permission).toHaveBeenCalledTimes(2)
  })
})

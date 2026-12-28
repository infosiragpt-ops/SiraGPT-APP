import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { ComposerVoiceModeButton } from "@/components/chat/composer-voice-mode-toggle"
import { VoiceModePanel } from "@/components/chat/voice-mode-panel"
import { TooltipProvider } from "@/components/ui/tooltip"
import type { VoiceConversation, VoiceConversationView } from "@/lib/chat/voice-conversation"

afterEach(cleanup)

function mockSession(overrides: Partial<VoiceConversationView> = {}, canMeasure = true) {
  let state: VoiceConversationView = {
    phase: "listening",
    hearing: false,
    micMuted: false,
    speakerMuted: false,
    caption: "",
    lastHeard: "",
    error: null,
    canRetry: false,
    ...overrides,
  }
  const listeners = new Set<() => void>()
  const session = {
    levels: [0.2, 0.5, 0.3],
    since: Date.now(),
    canMeasure,
    current: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    sendNow: vi.fn(),
    retry: vi.fn(),
    resumeListening: vi.fn(),
    interrupt: vi.fn(),
    toggleMicMute: vi.fn(),
    toggleSpeakerMute: vi.fn(),
    close: vi.fn(),
    setState: (patch: Partial<VoiceConversationView>) => {
      state = { ...state, ...patch }
      listeners.forEach((fn) => fn())
    },
  }
  return session
}

describe("ComposerVoiceModeButton", () => {
  it("labels itself «Usar el modo de voz» and triggers on click", () => {
    const onToggle = vi.fn()
    render(
      <TooltipProvider>
        <ComposerVoiceModeButton onToggle={onToggle} />
      </TooltipProvider>,
    )
    const btn = screen.getByTestId("composer-voice-mode-trigger")
    expect(btn).toHaveAttribute("aria-label", "Usar el modo de voz")
    expect(btn).toHaveAttribute("aria-pressed", "false")
    fireEvent.click(btn)
    expect(onToggle).toHaveBeenCalledOnce()
  })

  it("reflects active state with is-on styling and exit label", () => {
    render(
      <TooltipProvider>
        <ComposerVoiceModeButton active onToggle={vi.fn()} />
      </TooltipProvider>,
    )
    const btn = screen.getByTestId("composer-voice-mode-trigger")
    expect(btn).toHaveAttribute("aria-label", "Salir del modo de voz")
    expect(btn).toHaveAttribute("aria-pressed", "true")
    expect(btn.className).toContain("is-on")
  })
})

describe("VoiceModePanel", () => {
  it("shows listening state, mute toggles, and closes on Escape or button click", () => {
    const session = mockSession({ phase: "listening", hearing: false })
    const onClose = vi.fn()
    render(<VoiceModePanel session={session as unknown as VoiceConversation} onClose={onClose} />)

    const panel = screen.getByTestId("voice-mode-panel")
    expect(panel).toHaveAttribute("data-phase", "listening")
    expect(screen.getByText("Escuchando…")).toBeInTheDocument()

    fireEvent.click(screen.getByRole("button", { name: "Silenciar micrófono" }))
    expect(session.toggleMicMute).toHaveBeenCalledOnce()

    fireEvent.click(screen.getByRole("button", { name: "Silenciar voz" }))
    expect(session.toggleSpeakerMute).toHaveBeenCalledOnce()

    fireEvent.keyDown(panel, { key: "Escape" })
    expect(onClose).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole("button", { name: "Terminar modo de voz" }))
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it("shows «Enviar ahora» when hearing voice and «Interrumpir» while speaking", () => {
    const hearingSession = mockSession({ phase: "listening", hearing: true })
    const { rerender } = render(
      <VoiceModePanel session={hearingSession as unknown as VoiceConversation} onClose={vi.fn()} />,
    )
    expect(screen.getByText("Te escucho…")).toBeInTheDocument()
    fireEvent.click(screen.getByRole("button", { name: "Enviar ahora" }))
    expect(hearingSession.sendNow).toHaveBeenCalledOnce()

    const speakingSession = mockSession({ phase: "speaking", caption: "Aquí está la respuesta." })
    rerender(<VoiceModePanel session={speakingSession as unknown as VoiceConversation} onClose={vi.fn()} />)
    expect(screen.getByText("Hablando…")).toBeInTheDocument()
    expect(screen.getByText("Aquí está la respuesta.")).toBeInTheDocument()
    fireEvent.click(screen.getByRole("button", { name: "Interrumpir" }))
    expect(speakingSession.interrupt).toHaveBeenCalledOnce()
  })

  it("offers retry and resume controls when transcription fails", () => {
    const session = mockSession({
      phase: "error",
      error: "No se pudo transcribir. Tu audio sigue aquí.",
      canRetry: true,
    })
    render(<VoiceModePanel session={session as unknown as VoiceConversation} onClose={vi.fn()} />)
    expect(screen.getByRole("alert")).toHaveTextContent("No se pudo transcribir. Tu audio sigue aquí.")
    fireEvent.click(screen.getByRole("button", { name: "Reintentar" }))
    expect(session.retry).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole("button", { name: "Seguir escuchando" }))
    expect(session.resumeListening).toHaveBeenCalledOnce()
  })
})

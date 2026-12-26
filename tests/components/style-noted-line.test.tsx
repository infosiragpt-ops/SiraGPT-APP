import { describe, expect, it, vi } from "vitest"
import { fireEvent, render, screen } from "@testing-library/react"

const open = vi.fn()
vi.mock("@/lib/chat/open-settings", () => ({ openSettingsSection: (...args: unknown[]) => open(...args) }))

import { StyleNotedLine } from "@/components/chat/style-noted-line"

const styleNoted = { kind: "images", skill: "mi-estilo-imagenes", title: "Mi estilo de imágenes", notes: ["Fondo blanco liso.", "Sin texto."] }

describe("StyleNotedLine", () => {
  it("says what was kept and opens it in Settings", () => {
    render(<StyleNotedLine metadata={JSON.stringify({ styleNoted })} />)
    const line = screen.getByTestId("style-noted-line")
    expect(line.textContent).toBe("Anotado en «Mi estilo de imágenes»: Fondo blanco liso. Sin texto.")
    fireEvent.click(line)
    expect(open).toHaveBeenCalledWith("skills", { skillsTab: "mine" })
  })

  it("is not there when nothing was kept", () => {
    const { container, rerender } = render(<StyleNotedLine metadata={{ taskId: "t1" }} />)
    for (const metadata of [undefined, null, "", "{broken", { styleNoted: { title: "Mi estilo", notes: [] } }]) {
      rerender(<StyleNotedLine metadata={metadata} />)
      expect(container.innerHTML).toBe("")
    }
  })
})

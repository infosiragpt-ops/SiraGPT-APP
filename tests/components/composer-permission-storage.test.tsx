import { createElement } from "react"
import { act, fireEvent, render, screen } from "@testing-library/react"
import { expect, it, vi } from "vitest"
import { ComposerPermissionMenu } from "@/components/chat/composer-permission-menu"
import { composerGenerateFlags, composerRevision, writeComposerPermission, clearComposerSessions } from "@/lib/chat/composer-session"

vi.mock("@/lib/auth-context-integrated", () => ({ useAuth: () => ({ user: { id: "menu-qa" } }) }))

it("refleja la restricción ante un fallo de lectura y respeta la elección explícita del menú", async () => {
  const owner = "menu-qa"
  writeComposerPermission("full", owner)
  const original = composerRevision(owner)
  const view = render(createElement(ComposerPermissionMenu))
  const button = screen.getByTestId("composer-permission-chip")
  expect(button).toHaveAttribute("data-level", "full")
  const block = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked") })
  try {
    await act(async () => {
      expect(composerGenerateFlags(owner)).toEqual({ permission: "read", disableAgentic: true })
    })
    expect(button).toHaveAttribute("data-level", "read")
    expect(composerRevision(owner)).not.toBe(original)
    fireEvent.click(button)
    fireEvent.click(await screen.findByText("Protegido"))
    expect(button).toHaveAttribute("data-level", "protected")
    expect(composerGenerateFlags(owner)).toEqual({ permission: "protected" })
  } finally {
    view.unmount()
    block.mockRestore()
    clearComposerSessions()
  }
})

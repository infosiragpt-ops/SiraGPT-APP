import { afterEach, describe, expect, it, vi } from "vitest"
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { ConversationIndex } from "@/components/chat/conversation-index"

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => `chat.${key}` }))

const prompts = ["Primera", "Segunda", "Tercera"].map((text, at) => ({ id: `u${at + 1}`, text }))
afterEach(cleanup)

describe("ConversationIndex", () => {
  it("stays out of a short conversation", () => {
    render(<ConversationIndex prompts={prompts.slice(0, 2)} viewport={document.createElement("div")} onJump={vi.fn()} />)
    expect(screen.queryByTestId("conversation-index")).toBeNull()
  })

  it("opens from its button, jumps to a question and closes", () => {
    const onJump = vi.fn()
    render(<ConversationIndex prompts={prompts} viewport={document.createElement("div")} onJump={onJump} />)
    const trigger = screen.getByRole("button", { name: "chat.index" })
    expect(trigger).toHaveAttribute("aria-expanded", "false")
    expect(screen.queryByText("Segunda")).toBeNull()
    fireEvent.click(trigger)
    expect(trigger).toHaveAttribute("aria-expanded", "true")
    fireEvent.click(screen.getByText("Segunda"))
    expect(onJump).toHaveBeenCalledWith("u2")
    expect(screen.queryByText("Segunda")).toBeNull()
    expect(trigger).toHaveFocus()
  })

  it("Escape closes it and gives the focus back", () => {
    render(<ConversationIndex prompts={prompts} viewport={document.createElement("div")} onJump={vi.fn()} />)
    const trigger = screen.getByRole("button", { name: "chat.index" })
    fireEvent.click(trigger)
    fireEvent.keyDown(screen.getByText("Tercera"), { key: "Escape" })
    expect(screen.queryByText("Tercera")).toBeNull()
    expect(trigger).toHaveFocus()
  })
})

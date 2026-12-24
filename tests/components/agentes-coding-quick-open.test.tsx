import { fireEvent, screen } from "@testing-library/react"
import { render } from "./coding-i18n"
import { expect, it, vi } from "vitest"
import { CodingQuickOpen } from "@/components/agentes/coding-quick-open"

it("keeps the chosen file by identity across a live reorder and blocks a missing or busy result", () => {
  const onOpen = vi.fn()
  const onDismiss = vi.fn()
  const picker = (paths: string[], busy = false) => <CodingQuickOpen
    onOpen={onOpen} onDismiss={onDismiss} busy={busy} files={paths.map(path => ({ path }))} />
  const { rerender } = render(picker(["b.ts", "c.ts", "d.ts"]))
  const query = screen.getByRole("combobox")
  fireEvent.keyDown(query, { key: "ArrowDown" })
  const selected = () => screen.queryByRole("option", { selected: true })
  expect(selected()).toHaveTextContent("c.ts")
  rerender(picker(["a.ts", "b.ts", "c.ts", "d.ts"]))
  expect(selected()).toHaveTextContent("c.ts")
  expect(query).toHaveAttribute("aria-activedescendant", selected()?.id)
  rerender(picker(["a.ts", "b.ts", "d.ts"]))
  expect(selected()).toBeNull()
  expect(query).not.toHaveAttribute("aria-activedescendant")
  fireEvent.keyDown(query, { key: "Enter" })
  expect(onDismiss).not.toHaveBeenCalled()
  expect(onOpen).not.toHaveBeenCalled()
  fireEvent.keyDown(query, { key: "ArrowUp" })
  expect(selected()).toHaveTextContent("a.ts")
  rerender(picker(["a.ts", "b.ts", "d.ts"], true))
  fireEvent.keyDown(query, { key: "Enter" })
  fireEvent.click(screen.getByText("a.ts"))
  expect(onOpen).not.toHaveBeenCalled()
  rerender(picker(["a.ts", "b.ts", "d.ts"]))
  fireEvent.keyDown(query, { key: "Enter", isComposing: true })
  fireEvent.keyDown(query, { key: "Enter", repeat: true })
  expect(onOpen).not.toHaveBeenCalled()
  fireEvent.keyDown(query, { key: "Enter" })
  expect(onOpen).toHaveBeenCalledExactlyOnceWith("a.ts")
  expect(onDismiss).toHaveBeenCalledTimes(1)
})

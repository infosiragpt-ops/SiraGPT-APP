import { useRef } from "react"
import { NextIntlClientProvider } from "next-intl"
import { fireEvent, render, screen } from "@testing-library/react"
import { expect, it, vi } from "vitest"
import { ReaderFind } from "@/components/chat/reader-find"
import { ReaderBody } from "@/components/chat/reader-body"
import es from "@/messages/es.json"

const data = {
  kind: "page" as const, title: "Cifras", domain: "example.org", url: "https://example.org/",
  text: "Energía **so**[lar](/sol)\n\nMás [energía](/energia) **solar** en junio.", truncated: false,
}
const target = { query: "energia solar", index: 1 }

function View({ follow }: { follow: () => void }) {
  const input = useRef<HTMLInputElement>(null)
  const article = useRef<HTMLDivElement>(null)
  return <NextIntlClientProvider locale="es" timeZone="UTC" messages={{ reader: es.reader }}>
    <ReaderFind article={article} input={input} initial={target} onClose={() => {}} />
    <div ref={article}><ReaderBody data={data} follow={follow} /></div>
  </NextIntlClientProvider>
}

it("initializes after mounting its next sibling and keeps the jump on unrelated rerenders", async () => {
  const first = vi.fn(), second = vi.fn()
  const view = render(<View follow={first} />)
  expect(screen.getByRole("status")).toHaveTextContent("2 de 2")
  expect(screen.getByRole("textbox")).toHaveFocus()
  expect(window.getSelection()?.toString()).toBe("energía solar")
  const link = screen.getByRole("button", { name: "energía" })
  view.rerender(<View follow={second} />)
  await Promise.resolve()
  expect(screen.getByRole("button", { name: "energía" })).toBe(link)
  fireEvent.click(link)
  expect(first).not.toHaveBeenCalled()
  expect(second).toHaveBeenCalledWith(expect.anything(), "https://example.org/energia")
  expect(screen.getByRole("status")).toHaveTextContent("2 de 2")
  fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" })
  expect(window.getSelection()?.toString()).toBe("Energía solar")
  view.unmount()
  expect(window.getSelection()?.toString()).toBe("")
})

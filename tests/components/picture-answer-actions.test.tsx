import { describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import * as React from "react"

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key, useLocale: () => "es" }))
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }), usePathname: () => "/agentes", useSearchParams: () => new URLSearchParams() }))

import MessageComponent, { areMessagePropsEqual } from "@/components/message-component"

const next = ["Quita el texto", "Hazla para estado de WhatsApp"]
const picture = (id: string, more = {}) => ({
  id, fileId: id, type: "image", mimeType: "image/png", name: `${id}.png`, url: `/uploads/images/${id}.png`, width: 1024, height: 1536, ...more,
})
const answer = (files: unknown[], content = "/uploads/images/nina.png") => ({ id: "a1", chatId: "c1", role: "ASSISTANT", content, files: JSON.stringify(files) })
const show = (message: ReturnType<typeof answer>, more = {}) => render(
  <MessageComponent message={message} user={null} onRegenerate={vi.fn()} updateMessageInChat={vi.fn()} onCreateDocument={vi.fn()} {...more} />,
)

describe("the actions of a created picture", () => {
  it("is downloaded from the row of actions: it has no words to copy, read or turn into a document", () => {
    show(answer([picture("nina")]))
    expect(screen.getByRole("button", { name: "Descargar" })).toBeVisible()
    for (const name of ["Copiar", "Leer en voz alta", "createDocument"]) expect(screen.queryByRole("button", { name })).toBeNull()
  })

  it("keeps the words of an answer that also has a picture", () => {
    show(answer([picture("nina")], "Había una vez una niña que saludaba desde su bicicleta."))
    for (const name of ["Descargar", "Copiar"]) expect(screen.getByRole("button", { name })).toBeVisible()
  })

  it("asks what was foreseen for that picture with one tap", async () => {
    const onPictureRequest = vi.fn()
    show(answer([picture("nina", { next })]), { onPictureRequest })
    await userEvent.click(screen.getByRole("button", { name: "Hazla para estado de WhatsApp" }))
    expect(onPictureRequest).toHaveBeenCalledExactlyOnceWith("Hazla para estado de WhatsApp", [expect.objectContaining({ fileId: "nina", chatId: "c1", width: 1024 })])
  })

  it("foresees only below the last answer", () => {
    show(answer([picture("nina", { next })]))
    expect(screen.queryByRole("button", { name: next[0] })).toBeNull()
  })

  it("asks what was foreseen for a set of all its pictures", async () => {
    const onPictureRequest = vi.fn()
    show(answer([picture("nina", { next: ["Ponlas todas en un PDF"] }), picture("nino")]), { onPictureRequest })
    await userEvent.click(screen.getByRole("button", { name: "Ponlas todas en un PDF" }))
    expect(onPictureRequest.mock.calls).toEqual([["Ponlas todas en un PDF", [expect.objectContaining({ fileId: "nina" }), expect.objectContaining({ fileId: "nino" })]]])
  })

  it("is drawn again when it stops being the last answer", () => {
    const message = answer([picture("nina", { next })])
    expect(areMessagePropsEqual({ message, onPictureRequest: vi.fn() }, { message })).toBe(false)
  })
})

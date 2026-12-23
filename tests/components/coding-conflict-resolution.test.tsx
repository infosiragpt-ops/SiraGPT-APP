import { NextIntlClientProvider } from "next-intl"
import en from "@/messages/en.json"
import es from "@/messages/es.json"
import { fireEvent, render as mount, screen } from "@testing-library/react"
import { render } from "./coding-i18n"
import { afterEach, describe, expect, it, vi } from "vitest"

import { CodingConflictResolution } from "@/components/agentes/coding-conflict-resolution"
import { planEditorMerge } from "@/lib/agentes-coding/editor-merge"

const base = "one\r\nb\r\ntwo\r\nd\r\ne\r\nf\r\nlast"
const mine = "1\r\nb\r\n2\r\nd\r\ne\r\nf\r\nfinal"
const remote = "I\r\nb\r\nII\r\nd\r\nE\r\nf\r\nend"

function show() {
  const plan = planEditorMerge(base, mine, remote)!
  const onStage = vi.fn()
  const onBack = vi.fn()
  render(<CodingConflictResolution path="app.js" plan={plan} onStage={onStage} onBack={onBack}/>)
  return { onStage, onBack }
}

const button = (name: string) => screen.getByRole("button", { name })
const choose = (name: string) => fireEvent.click(button(name))
const editor = () => screen.getByRole("textbox", { name: "Resultado del bloque" })

describe("revisión por bloques en Coding", () => {
  afterEach(() => { vi.restoreAllMocks() })

  it("bloquea la preparación hasta elegir cada parte y permite revisar una respuesta anterior", () => {
    const { onStage } = show()
    expect(button("Preparar borrador")).toBeDisabled()
    expect(button("Bloque anterior")).toBeDisabled()
    choose("Mi borrador")
    expect(button("Mi borrador")).toHaveAttribute("aria-pressed", "true")
    choose("Ir al pendiente")
    choose("Proyecto")
    choose("Bloque anterior")
    expect(button("Mi borrador")).toHaveAttribute("aria-pressed", "true")
    choose("Ir al pendiente")
    expect(button("Bloque siguiente")).toBeDisabled()
    expect(button("Preparar borrador")).toBeDisabled()
    choose("Escribir mi versión")
    fireEvent.change(editor(), { target: { value: "ok\nsigue" } })
    choose("Bloque anterior")
    choose("Bloque siguiente")
    expect(editor()).toHaveValue("ok\nsigue")
    expect(onStage).not.toHaveBeenCalled()
    choose("Preparar borrador")
    expect(onStage).toHaveBeenCalledExactlyOnceWith("1\r\nb\r\nII\r\nd\r\nE\r\nf\r\nok\r\nsigue")
  })

  it("mantiene la edición manual al cambiar de opción y distingue un borrado intencional", () => {
    const { onStage } = show()
    choose("Proyecto")
    choose("Escribir mi versión")
    expect(editor()).toHaveValue("I\n")
    fireEvent.change(editor(), { target: { value: "" } })
    choose("Mi borrador")
    choose("Escribir mi versión")
    expect(editor()).toHaveValue("")
    expect(screen.getByText("Este bloque se eliminará.")).toBeVisible()
    choose("Ir al pendiente")
    choose("Mi borrador")
    choose("Ir al pendiente")
    choose("Proyecto")
    choose("Preparar borrador")
    expect(onStage).toHaveBeenCalledExactlyOnceWith("b\r\n2\r\nd\r\nE\r\nf\r\nend")
  })

  it("permite cancelar el cierre sin descartar respuestas ni preparar una copia", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true)
    const { onStage, onBack } = show()
    choose("Escribir mi versión")
    fireEvent.change(editor(), { target: { value: "Pendiente" } })
    fireEvent.keyDown(editor(), { key: "Escape" })
    expect(onBack).not.toHaveBeenCalled()
    expect(editor()).toHaveValue("Pendiente")
    choose("Volver")
    expect(onBack).toHaveBeenCalledTimes(1)
    expect(onStage).not.toHaveBeenCalled()
    expect(confirm).toHaveBeenCalledTimes(2)
  })
})


it("keeps explicit choices and CRLF text when translation context changes", () => {
  const onStage = vi.fn()
  const plan = planEditorMerge(base, mine, remote)!
  const view = (english: boolean) => (
    <NextIntlClientProvider timeZone="America/Lima" locale={english ? "en" : "es"} messages={english ? en : es}>
      <CodingConflictResolution path="app.js" plan={plan} onStage={onStage} onBack={vi.fn()} />
    </NextIntlClientProvider>
  )
  const mounted = mount(view(false))
  choose("Mi borrador")
  choose("Ir al pendiente")
  choose("Escribir mi versión")
  fireEvent.change(editor(), { target: { value: "café\n€/día\n" } })
  mounted.rerender(view(true))
  expect(screen.getByRole("heading")).toHaveTextContent("Block 2 of 3")
  expect(screen.getByRole("textbox", { name: "Block result" })).toHaveValue("café\n€/día\n")
  choose("Go to unresolved")
  choose("Project")
  choose("Prepare draft")
  expect(onStage).toHaveBeenCalledExactlyOnceWith("1\r\nb\r\ncafé\r\n€/día\r\nd\r\nE\r\nf\r\nend")
})

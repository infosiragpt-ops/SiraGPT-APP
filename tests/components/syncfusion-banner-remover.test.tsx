import { act, fireEvent, render } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { SyncfusionBannerRemover } from "@/components/SyncfusionBannerRemover"

const NAG = "This application was built using a trial version of Syncfusion Essential Studio."

function addDialog(className: string, text: string) {
  const dialog = document.createElement("div")
  dialog.className = className
  dialog.setAttribute("role", "dialog")
  dialog.textContent = text
  document.body.append(dialog)
  return dialog
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); document.body.innerHTML = "" })

describe("SyncfusionBannerRemover", () => {
  it("does not search the page for each key typed", () => {
    render(<SyncfusionBannerRemover />)
    act(() => { vi.advanceTimersByTime(100) })

    const search = vi.spyOn(document, "querySelectorAll")
    for (const key of "hola") fireEvent.keyDown(document.body, { key })
    act(() => { vi.advanceTimersByTime(100) })

    expect(search).not.toHaveBeenCalled()
  })

  it("still removes the licence banner, and only that one", async () => {
    render(<SyncfusionBannerRemover />)
    act(() => { vi.advanceTimersByTime(100) })

    const ours = addDialog("app-dialog", "¿Eliminar este chat?")
    const inserted = addDialog("e-dialog", NAG)
    await act(async () => { await vi.advanceTimersByTimeAsync(300) })
    expect(inserted.isConnected).toBe(false)

    const late = addDialog("e-dialog", "")
    await act(async () => { await vi.advanceTimersByTimeAsync(300) })
    late.textContent = NAG
    fireEvent.click(document.body)
    await act(async () => { await vi.advanceTimersByTimeAsync(100) })
    expect(late.isConnected).toBe(false)
    expect(ours.isConnected).toBe(true)
  })
})

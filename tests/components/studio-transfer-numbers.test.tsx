import React from "react"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { NextIntlClientProvider } from "next-intl"
import { afterEach, expect, it, vi } from "vitest"
import { StudioTransfer } from "@/components/chat/studio-transfer"
import { freshReview } from "@/lib/documents/history"
import type { TextBlock } from "@/lib/documents/model"
import { indexSheets } from "@/lib/documents/sheet"
import { openStudioSav } from "@/lib/documents/statistical-sav-reader"
import * as files from "@/lib/documents/studio"
import es from "@/messages/es.json"
import en from "@/messages/en.json"

const select = (id: string, value: string) => fireEvent.change(screen.getByTestId(id), { target: { value } })
const button = () => screen.getByTestId("transfer-download") as HTMLButtonElement
const options = () => screen.getByTestId("transfer-values") as HTMLSelectElement

function open(locale: string, code = "yyyy-mm-dd", last = "43831") {
  const messages = locale === "es" ? es : en
  const rows = [["Resumen", "Descripción", "Etiquetas"], ["Norte", "43830", "0.125"], ["Sur", last, "0"]]
  const blocks: TextBlock[] = rows.flatMap((row, r) => row.map((text, c) => ({
    kind: r && c ? "number" as const : "cell" as const, text,
    cell: { sheet: "Tareas", row: r + 1, col: c + 1 }, location: "Tareas",
  })))
  const source = {
    mode: "sheet" as const, sheet: indexSheets(blocks).get("Tareas")!, blocks, review: freshReview(),
    workbook: { numbers: { date1904: true, writable: true, cells: new Map([
      ["B2", code], ["B3", code], ["C2", "0.0%"], ["C3", "0.0%"],
    ]) } },
  }
  const errors = vi.fn()
  const download = vi.spyOn(files, "downloadCopy").mockImplementation(() => {})
  render(<NextIntlClientProvider locale={locale} messages={messages} timeZone="UTC" onError={errors}>
    <StudioTransfer source={source} disabled={false} />
  </NextIntlClientProvider>)
  fireEvent.click(screen.getByTestId("transfer-open"))
  return { t: messages.studio, download, errors }
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it.each(["es", "en"])("asks before exporting display text or SPSS dates and resets on a changed range (%s)", async locale => {
  const { t, download, errors } = open(locale)
  select("transfer-target", "jira")
  expect(screen.getByLabelText(t.transferValues)).toBe(options())
  expect(screen.getByTestId("transfer-values-info").textContent).toContain("43830 → 2024-01-01")
  expect(screen.getByTestId("transfer-values-info").textContent).toContain("1904")
  expect(button().disabled).toBe(true)
  select("transfer-values", "shown")
  expect(screen.getByRole("cell", { name: "12.5%" })).toBeTruthy()
  fireEvent.click(button())
  await waitFor(() => expect(download).toHaveBeenCalledTimes(1))
  expect(await download.mock.calls[0][0].text()).toContain('"Norte","2024-01-01","12.5%"')
  select("transfer-target", "sps")
  expect(screen.getByLabelText(t.transferDates)).toBe(options())
  expect(options().value).toBe("")
  expect(button().disabled).toBe(true)
  expect(screen.queryByTestId("transfer-sav")).toBeNull()
  select("transfer-values", "iso")
  expect(screen.getByTestId("studio-transfer").querySelector("pre")!.textContent).toContain("1 '2024-01-01'")
  fireEvent.click(screen.getByTestId("transfer-sav"))
  await waitFor(() => expect(download).toHaveBeenCalledTimes(2))
  const sav = await openStudioSav(download.mock.calls[1][0])
  expect(sav.sav?.[1].measure).toBe("nominal")
  expect(sav.sav?.[1].labels).toEqual(["2024-01-01", "2024-01-02"])
  expect(sav.savStudy!(new Map()).cases[0]).toEqual(["1", "1", "0.125"])
  select("transfer-values", "stored")
  expect(screen.getByTestId("studio-transfer").querySelector("pre")!.textContent).toContain("1 43830 0.125")
  select("transfer-range", "A1:B3")
  expect(options().value).toBe("")
  expect(button().disabled).toBe(true)
  expect(download).toHaveBeenCalledTimes(2)
  expect(errors).not.toHaveBeenCalled()
})

it("keeps analysis on stored values and requires a fresh choice after clearing it", () => {
  const { t, download } = open("es")
  select("transfer-target", "html")
  select("transfer-values", "shown")
  fireEvent.click(screen.getByTestId("analysis-toggle"))
  fireEvent.click(screen.getByTestId("analysis-add-sort"))
  expect(screen.getByText(t.transferPlanRaw)).toBeTruthy()
  expect(screen.getByRole("cell", { name: "43830" })).toBeTruthy()
  expect(screen.queryByTestId("transfer-values")).toBeNull()
  fireEvent.click(screen.getByTestId("analysis-clear"))
  expect(options().value).toBe("")
  expect(button().disabled).toBe(true)
  expect(download).not.toHaveBeenCalled()
})

it("requires an explicit serial choice for fractional days and does not offer a lossy date conversion", () => {
  const { t } = open("es", "yyyy-mm-dd", "43831.5")
  select("transfer-target", "sps")
  expect(screen.getByText(t.transferMixed)).toBeTruthy()
  expect(screen.queryByText(t.transferIso)).toBeNull()
  expect(button().disabled).toBe(true)
  expect(screen.queryByTestId("transfer-sav")).toBeNull()
  select("transfer-values", "stored")
  expect(button().disabled).toBe(false)
  expect(screen.getByTestId("studio-transfer").querySelector("pre")!.textContent).toContain("2 43831.5 0")
})

it("warns if the number format is unknown and keeps the stored value", () => {
  const { t } = open("en", "00000")
  select("transfer-target", "html")
  expect(screen.getByText(t.transferUnknown)).toBeTruthy()
  expect(screen.getByRole("cell", { name: "43830" })).toBeTruthy()
  expect(screen.queryByTestId("transfer-values")).toBeNull()
  expect(button().disabled).toBe(false)
})

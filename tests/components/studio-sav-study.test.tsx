import React from "react"
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { NextIntlClientProvider } from "next-intl"
import { afterEach, expect, it, vi } from "vitest"
import StudioSavStudy from "@/components/chat/studio-sav-study"
import { StudioStatistics } from "@/components/chat/studio-statistics"
import { statisticalSav } from "@/lib/documents/statistical-sav"
import { openStudioSav } from "@/lib/documents/statistical-sav-reader"
import * as report from "@/lib/documents/statistical-report"
import * as files from "@/lib/documents/studio"
import es from "@/messages/es.json"
import en from "@/messages/en.json"

const sample = [["Sede", "Valor", "Vacío"], ["A", "8.25", ""], ["B", "3.14", ""], ["B", "", ""]]

async function fixture(rows = sample) {
  const source = await openStudioSav(new File([statisticalSav(rows)], "muestra.sav"))
  return source.savStudy!
}
const select = (id: string, value: string) => fireEvent.change(screen.getByTestId(id), { target: { value } })

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it.each(["es", "en"])("calculates a signed interval from a saved and an edited date in %s", async locale => {
  const messages = locale === "es" ? es : en
  const file = statisticalSav([
    ["Sede", "Inicio", "Fin", "Viajes"],
    ["A", "2024-02-28", "2024-03-01", "6"],
    ["B", "2024-03-01", "", "2"],
  ], undefined, new Set([1, 2]))
  const { savStudy } = await openStudioSav(new File([file], "Fechas.sav"))
  const intlError = vi.fn()
  render(<NextIntlClientProvider locale={locale} messages={messages} timeZone="UTC" onError={intlError}>
    <StudioSavStudy read={savStudy!} changes={new Map([[10, "2024-02-29"]])} name="Fechas.sav" onClose={() => {}} />
  </NextIntlClientProvider>)
  select("study-first", "1")
  const results = () => screen.getByTestId("study-results")
  expect(results().textContent).toContain("2024-02-28")
  select("study-mode", "two")
  const selected = (id: string) => (screen.getByTestId("study-" + id) as HTMLSelectElement).value
  expect(selected("second")).toBe("2")
  expect(results().textContent).toContain(locale === "es" ? "Diferencias en días" : "Differences in days")
  expect([...results().querySelectorAll("tbody tr")].map(row => row.lastElementChild!.textContent).slice(-2)).toEqual(["-1", "2"])
  select("study-second", "1")
  expect(selected("first")).toBe("2")
  expect([...results().querySelectorAll("tbody tr")].map(row => row.lastElementChild!.textContent).slice(-2)).toEqual(["-2", "1"])
  select("study-first", "3")
  expect(selected("second")).toBe("0")
  expect(screen.queryByRole("alert")).toBeNull()
  expect(intlError).not.toHaveBeenCalled()
})

it.each(["es", "en"])("uses the fixed levels and shows only meaningful actions in %s", async locale => {
  const messages = locale === "es" ? es : en
  const t = messages.studio
  const intlError = vi.fn()
  const read = await fixture()
  const view = (pending: Map<number, string>) =>
    <NextIntlClientProvider locale={locale} messages={messages} timeZone="UTC" onError={intlError}>
      <StudioSavStudy read={read} changes={pending} name="Datos.sav" onClose={() => {}} />
    </NextIntlClientProvider>
  const panel = render(view(new Map([[4, "2.134"]])))
  expect(screen.getByRole("alert").textContent).toBe(t.errorSavValue)
  expect(screen.queryByTestId("study-workbook")).toBeNull()
  panel.rerender(view(new Map([[3, "B"]])))
  expect(screen.queryByRole("alert")).toBeNull()
  expect(screen.queryByText(t.studyNone)).toBeNull()
  expect(screen.queryByText(t.studyAuto)).toBeNull()
  expect(screen.queryByText(t.studyLocal)).toBeNull()
  expect(screen.getByText(t.savStudyExcel)).toBeTruthy()
  select("study-mode", "two")
  expect(screen.getByTestId("study-results").querySelectorAll("tbody tr")).toHaveLength(1)
  select("study-mode", "one")
  select("study-first", "2")
  expect(screen.getByRole("alert").textContent).toBe(t.savStudyEmpty)
  expect(screen.queryByTestId("study-workbook")).toBeNull()
  select("study-first", "1")
  expect(screen.queryByRole("alert")).toBeNull()
  const download = vi.spyOn(files, "downloadCopy").mockImplementation(() => {})
  fireEvent.click(screen.getByTestId("study-workbook"))
  await waitFor(() => expect(download).toHaveBeenCalledOnce(), { timeout: 10_000 })
  expect(download.mock.calls[0][0].name).toBe("Datos-v2.xlsx")
  expect(intlError).not.toHaveBeenCalled()
}, 15_000)

it("shows an oversized crosstab without dropping either variable, and can return to frequencies", async () => {
  const rows = [["Sede", "Clave"], ...Array.from({ length: 32 }, (_, i) => ["S" + i, "C" + i])]
  const read = await fixture(rows)
  render(<NextIntlClientProvider locale="es" messages={es} timeZone="UTC">
    <StudioSavStudy read={read} changes={new Map()} name="Claves.sav" onClose={() => {}} />
  </NextIntlClientProvider>)
  select("study-mode", "two")
  expect(screen.getByRole("alert").textContent).toBe(es.studio.savStudySize)
  expect(screen.queryByTestId("study-workbook")).toBeNull()
  select("study-mode", "one")
  expect(screen.queryByRole("alert")).toBeNull()
  expect(screen.getByTestId("study-workbook")).toBeTruthy()
})

it("ignores stale downloads and never dispatches two copies of a pending report", async () => {
  const read = await fixture()
  const view = (changes: Map<number, string>) =>
    <NextIntlClientProvider locale="es" messages={es} timeZone="UTC">
      <StudioSavStudy read={read} changes={changes} name="Datos.sav" onClose={() => {}} />
    </NextIntlClientProvider>
  const download = vi.spyOn(files, "downloadCopy").mockImplementation(() => {})
  const releases: ((value: Blob) => void)[] = []
  const prepare = vi.spyOn(report, "studyWorkbook").mockImplementation(() =>
    new Promise(resolve => releases.push(resolve)))
  const panel = render(view(new Map()))
  const save = () => fireEvent.click(screen.getByTestId("study-workbook"))
  save()
  save()
  expect(prepare).toHaveBeenCalledOnce()
  panel.rerender(view(new Map([[3, "B"]])))
  save()
  expect(prepare).toHaveBeenCalledTimes(2)
  await act(async () => releases[0](new Blob(["first"])))
  expect(download).not.toHaveBeenCalled()
  panel.unmount()
  await act(async () => releases[1](new Blob(["second"])))
  expect(download).not.toHaveBeenCalled()
})

it("retains the data-only choice for syntax generated from ordinary tables", async () => {
  const read = await fixture()
  render(<NextIntlClientProvider locale="es" messages={es} timeZone="UTC">
    <StudioStatistics data={read(new Map())} choice={null} update={() => {}} download={() => {}}
      grouped={false} totals={false} />
  </NextIntlClientProvider>)
  expect(screen.getByRole("option", { name: es.studio.studyNone })).toBeTruthy()
})

import React from "react"
import { act, render, type RenderResult } from "@testing-library/react"
import { expect, vi } from "vitest"
import * as xlsx from "@/lib/xlsx-client"
import { SpreadsheetPreview } from "@/components/viewers/spreadsheet-preview"

// Observe the real parser's promise. A cold dynamic import, validation and
// rendering should not share Testing Library's one-second DOM polling window.
export async function openPreview(buffer: ArrayBuffer, visualPreview?: React.ReactNode, existing?: RenderResult) {
  const parser = vi.spyOn(xlsx, "readXlsxPreview")
  try {
    const sheet = <SpreadsheetPreview buffer={buffer} visualPreview={visualPreview} />
    if (existing) existing.rerender(sheet)
    const view = existing ?? render(sheet)
    expect(parser).toHaveBeenCalledTimes(1)
    await act(async () => { await parser.mock.results[0].value })
    return view
  } finally { parser.mockRestore() }
}

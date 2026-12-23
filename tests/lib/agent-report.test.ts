import { describe, expect, it } from "vitest"
import { activityCsv, activityRows, longestActions } from "@/lib/chat/agent-report"

describe("local activity report", () => {
  const steps = [
    { name: "web_search", blockIndex: 31, status: "completed", durationMs: 5.9, args: "private-query", description: "secret" },
    { name: "=PRIVATE()", blockIndex: 32, status: "executing", durationMs: NaN, search: { sources: ["private"] } },
    { name: "read_file", blockIndex: 34, status: "denied", durationMs: -7 },
    { name: "write_file", blockIndex: 35, status: "failed", isError: true, durationMs: 0 },
  ]
  const extra = [
    { stepIndex: 80, kind: "read", status: "completed", durationMs: 49 },
    { stepIndex: 81, kind: "verify", status: "completed", durationMs: 49 },
  ] as const
  it("only exposes categories, outcomes, ordered action numbers and measured milliseconds", () => {
    const rows = activityRows(steps, extra)
    expect(rows).toEqual([
      { number: 1, kind: "search", status: "completed", durationMs: 6 },
      { number: 2, kind: "action", status: "interrupted" },
      { number: 3, kind: "read", status: "denied" },
      { number: 4, kind: "edit", status: "error", durationMs: 0 },
      { number: 5, kind: "read", status: "completed", durationMs: 49 },
      { number: 6, kind: "verify", status: "completed", durationMs: 49 },
    ])
    expect(longestActions(rows).longest.map(row => row.number)).toEqual([5, 6, 1, 4])
    expect(longestActions(rows).recorded).toBe(4)
    expect(rows.map(row => row.number)).toEqual([1, 2, 3, 4, 5, 6])
    expect(longestActions([])).toEqual({ recorded: 0, longest: [] })
  })
  it("exports only filtered actions in source order, with empty times left blank", () => {
    const rows = activityRows(steps, extra).slice(1, 4)
    const csv = activityCsv(rows, { header: ["#", "Acción", 'Estado "actual"', "Tiempo, ms"], kind: k => k, status: s => s })
    expect(csv).toBe('\uFEFF"#","Acción","Estado ""actual""","Tiempo, ms"\r\n' +
      '2,"action","interrupted",\r\n3,"read","denied",\r\n4,"edit","error",0\r\n')
    expect(csv).not.toMatch(/private|secret|=|read_file|web_search|NaN/i)
  })
  it("shows at most five bars while keeping all eligible actions available", () => {
    const rows = activityRows(Array.from({ length: 200 }, (_, i) => ({
      blockIndex: i, durationMs: i * 2, status: "completed", name: "web_search",
    })), [])
    const { recorded, longest } = longestActions(rows)
    expect(recorded).toBe(200)
    expect(longest.map(row => row.number)).toEqual([200, 199, 198, 197, 196])
  })
})

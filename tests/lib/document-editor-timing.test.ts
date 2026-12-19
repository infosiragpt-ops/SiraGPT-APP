import { beforeEach, describe, expect, it } from "vitest"

import {
  MIN_GROUNDED_SAMPLES,
  clearDocumentEditDurations,
  elapsedDocumentEditMs,
  estimateDocumentEditRemainingMs,
  formatElapsedDuration,
  formatGroundedEstimate,
  formatStepDuration,
  readDocumentEditDurations,
  recordDocumentEditDuration,
} from "@/lib/document-editor-timing"

describe("document editor real timing and grounded estimation", () => {
  beforeEach(() => {
    window.localStorage.clear()
    clearDocumentEditDurations()
  })

  it("computes real non-negative elapsed time and rejects invalid timestamps", () => {
    expect(elapsedDocumentEditMs(10_000, 14_500)).toBe(4_500)
    expect(elapsedDocumentEditMs(15_000, 14_500)).toBe(0)
    expect(elapsedDocumentEditMs(null, 14_500)).toBeNull()
    expect(elapsedDocumentEditMs(0, 14_500)).toBeNull()
    expect(elapsedDocumentEditMs(Number.NaN, 14_500)).toBeNull()
  })

  it("never fabricates an ETA with fewer than MIN_GROUNDED_SAMPLES real measurements", () => {
    expect(MIN_GROUNDED_SAMPLES).toBe(3)
    expect(estimateDocumentEditRemainingMs({ elapsedMs: 2_000, samplesMs: [] })).toBeNull()
    expect(estimateDocumentEditRemainingMs({ elapsedMs: 2_000, samplesMs: [12_000] })).toBeNull()
    expect(estimateDocumentEditRemainingMs({ elapsedMs: 2_000, samplesMs: [12_000, 18_000] })).toBeNull()
    expect(formatGroundedEstimate(null)).toBeNull()
  })

  it("returns an empirical remaining window when grounded and clears it once elapsed exceeds P75 or stopping", () => {
    const samples = [10_000, 14_000, 20_000, 26_000]
    const grounded = estimateDocumentEditRemainingMs({ elapsedMs: 5_000, samplesMs: samples, budgetMs: 480_000 })
    expect(grounded).not.toBeNull()
    expect(grounded?.sampleCount).toBe(4)
    expect(grounded?.basis).toBe("session_history")
    expect(grounded!.minRemainingMs).toBeGreaterThanOrEqual(1_000)
    expect(grounded!.maxRemainingMs).toBeGreaterThanOrEqual(grounded!.minRemainingMs)
    expect(formatGroundedEstimate(grounded)).toMatch(/restante ~.*\(4 ediciones previas\)/)

    // Negative controls: once elapsed surpasses the empirical upper quartile, or when stopping/over budget, stop estimating.
    expect(estimateDocumentEditRemainingMs({ elapsedMs: 25_000, samplesMs: samples })).toBeNull()
    expect(estimateDocumentEditRemainingMs({ elapsedMs: 5_000, samplesMs: samples, stopping: true })).toBeNull()
    expect(estimateDocumentEditRemainingMs({ elapsedMs: 60_000, samplesMs: [90_000, 100_000, 110_000], budgetMs: 60_000 })).toBeNull()
  })

  it("isolates recorded durations by user and operation class without storing text or invalid values", () => {
    recordDocumentEditDuration("user-a", "local_word", 1_500)
    recordDocumentEditDuration("user-a", "local_word", 2_100)
    recordDocumentEditDuration("user-a", "model_word", 32_000)
    // Negative controls: out-of-range / NaN values are ignored.
    recordDocumentEditDuration("user-a", "local_word", 50)
    recordDocumentEditDuration("user-a", "local_word", Number.NaN)
    recordDocumentEditDuration("user-b", "local_word", 9_000)

    expect(readDocumentEditDurations("user-a", "local_word")).toEqual([1_500, 2_100])
    expect(readDocumentEditDurations("user-a", "model_word")).toEqual([32_000])
    expect(readDocumentEditDurations("user-b", "local_word")).toEqual([9_000])
    expect(readDocumentEditDurations(null, "local_word")).toEqual([])

    const raw = window.localStorage.getItem("sira:doc-edit-timing:v1:user-a") || ""
    expect(raw).not.toMatch(/docx|deepseek|openai|secret/i)
  })

  it("formats elapsed and per-step durations cleanly in Spanish", () => {
    expect(formatElapsedDuration(0)).toBe("0 s")
    expect(formatElapsedDuration(42_900)).toBe("42 s")
    expect(formatElapsedDuration(125_000)).toBe("2 min 5 s")
    expect(formatStepDuration(420)).toBe("420 ms")
    expect(formatStepDuration(2_350)).toBe("2.4 s")
    expect(formatStepDuration(15_000)).toBe("15 s")
    expect(formatStepDuration(undefined)).toBeNull()
  })
})

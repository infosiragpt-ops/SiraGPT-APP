import { expect, it } from "vitest"
import { reviewedSaveOutcome } from "@/lib/chat/review-memory"

const url = "https://docs.example.org/Notas"
const entry = { id: "e1", text: url, category: "work", source: "manual" }
const receipt = { entry, created: false, bookmarkPreserved: true }

it("confirms the retained topic only for the exact saved link", () => {
  expect(reviewedSaveOutcome(url, "personal", receipt)).toBe("bookmarkPreserved")
  for (const text of ["Solo texto", "http://localhost/privado", url + "#detalle", url + "?code=test", url + " nota"]) {
    expect(() => reviewedSaveOutcome(text, "personal", { ...receipt, entry: { ...entry, text } })).toThrow("invalid_receipt")
  }
  for (const bad of [
    { ...receipt, created: true }, { ...receipt, entry: { ...entry, source: "auto" } },
    { ...receipt, entry: { ...entry, category: "personal" } }, { ...receipt, entry: { ...entry, id: "" } },
  ]) expect(() => reviewedSaveOutcome(url, "personal", bad)).toThrow("invalid_receipt")
  expect(() => reviewedSaveOutcome(url, "work", receipt)).toThrow("invalid_receipt")
})

it.each([
  ["El depósito está cerrado", "EL DEPOSITO ESTA CERRADO", true],
  ["https://example.org/File", "https://example.org/file", false],
])("checks a duplicate with the vault's own identity rules: %s", (text, stored, same) => {
  const save = () => reviewedSaveOutcome(text, "knowledge", { entry: { ...entry, text: stored, category: "knowledge" }, created: false })
  if (same) expect(save()).toBe("alreadySaved")
  else expect(save).toThrow("invalid_receipt")
})

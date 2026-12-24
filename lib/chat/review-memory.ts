import type { apiClient } from "@/lib/api"
import { publicLink } from "./browser-reader"

/** The vault keeps a fact on one line, with single spaces. */
function noteText(value: string): string {
  return value.replace(/\s+/g, " ").trim()
}

// Duplicate prose can retain the original case and accents. URL paths are exact.
function equivalentFact(original: string, stored: unknown): boolean {
  if (original === stored) return true
  if (typeof stored !== "string" || /^https?:\/\/\S+$/i.test(original) || /^https?:\/\/\S+$/i.test(stored)) return false
  const fold = (value: string) => noteText(value).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
  return fold(original) === fold(stored)
}

export type NoteSaveOutcome = "added" | "alreadySaved" | "bookmarkPreserved"

export function reviewedSaveOutcome(value: string, topic: string, receipt: Awaited<ReturnType<typeof apiClient.addMemoryEntry>>): NoteSaveOutcome {
  const text = noteText(value)
  const { entry, created, bookmarkPreserved } = receipt
  if (!entry?.id) throw new Error("invalid_receipt")
  if (bookmarkPreserved === true) {
    // The only allowed topic mismatch is an explicitly confirmed, identical bookmark.
    if (created !== false || topic === "work" || entry.category !== "work" || entry.source !== "manual" ||
        entry.text !== text || !/^https?:\/\//.test(text) || /[\s#\\<>\u202a-\u202e\u2066-\u2069]/u.test(text) ||
        !publicLink(text)) throw new Error("invalid_receipt")
    return "bookmarkPreserved"
  }
  if (entry.category !== topic || (created === false ? !equivalentFact(text, entry.text) : entry.text !== text)) {
    throw new Error("invalid_receipt")
  }
  return created === false ? "alreadySaved" : "added"
}

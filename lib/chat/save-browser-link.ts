import { apiClient } from "@/lib/api"
import { authSessionSignal } from "@/lib/authenticated-fetch"
import { publicLink } from "./browser-reader"
import { refreshMemoryStatus } from "./use-memory-status"

export const MAX_SAVED_LINK_CHARS = 400

/** Called only after the user has confirmed the exact URL. No automatic retries. */
export async function saveBrowserLink(owner: string, url: string): Promise<void> {
  if (!owner || !url || url.length > MAX_SAVED_LINK_CHARS || publicLink(url) !== url) throw new Error("invalid_link")
  const session = authSessionSignal()
  const result = await apiClient.addMemoryEntry(url, "work", owner)
  if (result?.entry?.text !== url || result.entry.category !== "work") throw new Error("missing_entry")
  if (!session.aborted) void refreshMemoryStatus(owner, { invalidate: true })
}

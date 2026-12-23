"use client"

import { useEffect, useState } from "react"
import { apiClient } from "@/lib/api"
import { publicLink, type SourceLink } from "./browser-reader"

type Collection = { links: SourceLink[]; truncated: boolean }

// The response contains addresses only. Re-check it before presenting any
// action, even when a different API version or a stale proxy answers.
function parseLinks(data: { links: string[]; truncated: boolean }): Collection {
  if (!Array.isArray(data?.links) || data.links.length > 100 || typeof data.truncated !== "boolean") {
    throw new Error("invalid_saved_links")
  }
  const links: SourceLink[] = []
  for (const url of new Set(data.links)) {
    if (typeof url !== "string" || url.length > 400 || publicLink(url) !== url) continue
    const domain = new URL(url).hostname
    links.push({ url, title: domain, domain })
  }
  return { links, truncated: data.truncated }
}

// Both surfaces must verify the account before making a link actionable.
// Older responses without an account use the normal retry notice.
export function useSavedLinks(owner: string) {
  const [response, setResponse] = useState<{ owner?: string; data: Collection | "error" } | null>(null)
  useEffect(() => {
    if (!owner) return
    const controller = new AbortController()
    void apiClient.getMemoryLinks(controller.signal, true, owner)
      .then(list => {
        if (controller.signal.aborted) return
        if (list?.account !== owner) throw new Error("wrong_link_owner")
        setResponse({ owner, data: parseLinks(list) })
      })
      .catch(() => { if (!controller.signal.aborted) setResponse({ owner, data: "error" }) })
    return () => controller.abort()
  }, [owner])
  return response && response.owner === owner ? response.data : null
}

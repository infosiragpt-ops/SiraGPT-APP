"use client"

import { useEffect, type ReactNode } from "react"
import { useTranslations } from "next-intl"
import { PensandoBars } from "@/components/pensando-bars"
import { useSavedLinks } from "@/lib/chat/use-saved-links"
import type { SourceLink } from "@/lib/chat/browser-reader"

type Props = {
  owner: string
  filter: string
  onOpen: (url: string) => void
  onRetry: () => void
  onCompleteList?: (links: readonly SourceLink[]) => void
  actions: (source: SourceLink) => ReactNode
}

// Mounted on demand. Closing the reader, switching accounts or refreshing
// drops this list and cancels the request. Filtering never calls a provider.
export function ReaderSaved({ owner, filter, onOpen, onRetry, actions, onCompleteList }: Props) {
  const t = useTranslations("reader")
  const result = useSavedLinks(owner)
  useEffect(() => {
    // Only an authenticated, complete list can supersede a confirmed
    // receipt. A local filter or a truncated page proves no deletion.
    if (result && result !== "error" && !result.truncated) onCompleteList?.(result.links)
  }, [result, onCompleteList])

  const query = filter.trim().toLowerCase()
  const matches = result && result !== "error" ? result.links.filter(({ url }) => url.toLowerCase().includes(query)) : []
  return (
    <div className="reader-bookmarks" aria-busy={result === null}>
      <h3>{t("savedLinks")}</h3>
      {result === null ? (
        <p className="reader-status" role="status"><PensandoBars />{t("loadingLinks")}</p>
      ) : result === "error" ? (
        <div className="reader-notice" role="alert">
          <p>{t("linksError")}</p>
          <button type="button" onClick={onRetry}>{t("retry")}</button>
        </div>
      ) : (
        <>
          <p>{t(result.truncated ? "recentLinks" : "linksInfo")}</p>
          {matches.length === 0 ? (
            <p className="reader-notice" role="status">{t(result.links.length || result.truncated ? "noMatch" : "noLinks")}</p>
          ) : (
            <ul>
              {matches.map(source => (
                <li key={source.url} className="reader-hit">
                  <button type="button" data-testid="reader-saved-open" dir="ltr" onClick={() => onOpen(source.url)}>
                    <strong>{source.domain}</strong><bdi>{source.url}</bdi>
                  </button>
                  {actions(source)}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  )
}

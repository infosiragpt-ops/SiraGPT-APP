"use client"

import { useTranslations } from "next-intl"
import type { ReaderCitations } from "@/lib/documents/reader-report"

/** Word and PowerPoint share a display-only selector. Only the explicit
 * action in the target editor can copy the chosen text into a review. */
export function StudioCitationChoice({ citations, choice, onSelect, target }: {
  citations: ReaderCitations
  choice?: ReaderCitations["initial"]
  onSelect: (number: number) => void
  target: "footnote" | "speaker"
}) {
  const cite = useTranslations("readerCitation")
  return <>
    {citations.options.length > 1 && <label>{cite("selector")}
      <select data-testid={target + "-citations"} value={choice?.number}
        onChange={event => onSelect(Number(event.currentTarget.value))}>
        {citations.options.map(option => <option key={option.number} value={option.number}>
          {cite("location", { n: option.number, page: option.source, passage: option.passage,
            start: option.offset, end: option.end })}{option.partial && " · " + cite("partial")}
        </option>)}
      </select>
    </label>}
    {choice && <div key={choice.number} className="studio-citation-preview" data-testid={target + "-citation-preview"}
      tabIndex={0} role="region" aria-label={cite("preview")} aria-live="polite">
      <p dir="auto">{choice.text}</p>
      {choice.requested && <p>{cite("requested")} · <bdi>{choice.requested}</bdi></p>}
    </div>}
    {citations.skipped > 0 &&
      <span className="studio-caption">{cite("skipped", { count: citations.skipped })}</span>}
  </>
}

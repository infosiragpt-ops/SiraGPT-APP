import { useTranslations } from "next-intl"
import { AtSign, FileText, LockKeyhole } from "lucide-react"
import type { AtlasIndex } from "@/lib/documents/atlassian"
import type { Changes, TextBlock } from "@/lib/documents/model"
import "./studio-atlassian.css"

type Props = {
  book: AtlasIndex
  blocks: readonly TextBlock[]
  changes: Changes
  selected: number
  select: (index: number) => void
}

/** Show the marked text in its native line. Card links and account details
 * are deliberately absent from the display model, including the tooltips. */
export function AtlasContext({ book, blocks, selected, changes, select }: Props) {
  const t = useTranslations("studio")
  const { line, marks, section, role } = book.parts[selected]
  const current = line.indexOf(selected)
  const start = Math.max(0, current - 4)
  const end = Math.min(current + 5, line.length)
  return <div className="studio-atlas" data-testid="atlas-context">
    <div className="atlas-label">
      <FileText aria-hidden />
      <strong>{t("atlasFamily." + book.family)}</strong>
      <span>{t("atlasSection." + section)}</span>
      {marks.map(style => <span key={style} className="atlas-mark">{t("atlasMark." + style)}</span>)}
    </div>
    {line.length > 1 && <div className="atlas-line" role="group" aria-label={t("atlasLine")} dir="auto">
      {start > 0 && "…"}
      {line.slice(start, end).map((index, part) => {
        if (index === "break") return <br key={part} />
        if (index === "mention" || index === "locked") {
          const Icon = index === "mention" ? AtSign : LockKeyhole
          return <span className="atlas-inline" key={part}>
            <Icon aria-hidden />{t(index === "mention" ? "atlasMention" : "atlasObject")}
          </span>
        }
        const value = changes.get(index) ?? blocks[index].text
        const short = Array.from(value.slice(0, 321)).slice(0, 160).join("")
        return <button key={part} type="button" aria-current={index === selected ? "true" : undefined}
          data-marks={book.parts[index].marks.join(" ")} data-testid={"atlas-part-" + index} onClick={() => select(index)}>
          <bdi>{short || t("empty")}{short.length < value.length && "…"}</bdi>
        </button>
      })}
      {end < line.length && "…"}
    </div>}
    <p className="studio-caption">{t(role === "codeBlock" ? "atlasCodeHelp" : "atlasEditHelp")}</p>
  </div>
}

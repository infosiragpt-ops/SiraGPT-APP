import { useLayoutEffect, useRef } from "react"
import { useTranslations } from "next-intl"
import { Folder, Tag } from "lucide-react"
import type { BookPreview, Category } from "@/lib/documents/word-categories"

function ancestors(code: Category, codes: readonly Category[]) {
  const path: string[] = []
  let parent = code.parent
  while (parent && path.length < codes.length) {
    const group = codes.find(item => item.guid === parent)
    if (!group) break
    path.unshift(group.name)
    parent = group.parent
  }
  return path
}

function Detail({ item, codes }: { item: Category; codes: readonly Category[] }) {
  const t = useTranslations("codes")
  const path = ancestors(item, codes)
  return <>
    {path.length > 0 && <p className="codes-path">{path.map(label => <bdi key={label}>{label}</bdi>)}</p>}
    {item.codable === false && <strong>{t("group")}</strong>}
    {item.description && <p className="codes-description" dir="auto">{item.description}</p>}
  </>
}

function Swatch({ item }: { item: Category }) {
  const Icon = item.codable === false ? Folder : Tag
  return <span className="codes-swatch" aria-hidden>
    {item.color ? <span style={{ backgroundColor: item.color }} /> : <Icon />}
  </span>
}

export function SelectedCode({ item, codes }: { item: Category; codes: readonly Category[] }) {
  const t = useTranslations("codes")
  if (!(item.color || item.description || item.parent || item.codable === false)) return null
  return <div className="codes-current" data-testid="codes-detail">
    <Swatch item={item} />
    <div>
      <Detail item={item} codes={codes} />
      {item.color && <span className="codes-color">{item.color}</span>}
      {item.codable === false && <p>{t("groupHelp")}</p>}
    </div>
  </div>
}

export function BookReview({ preview }: { preview: BookPreview }) {
  const title = useRef<HTMLHeadingElement>(null)
  const t = useTranslations("codes")
  const { added, incoming } = preview
  useLayoutEffect(() => { title.current?.focus() }, [])
  return <section className="codes-import" data-testid="codes-preview" aria-labelledby="codes-preview-title">
    <header>
      <h3 ref={title} tabIndex={-1} id="codes-preview-title">{t("preview")}</h3>
      <p className="studio-caption">{t(added.size ? "previewHelp" : "unchanged")}</p>
    </header>
    <p className="codes-total" role="status">
      {t("importCounts", { n: added.size, kept: incoming.length - added.size })}
    </p>
    <ul>
      {incoming.map(item => <li key={item.guid}>
        <Swatch item={item} />
        <div>
          <h4><bdi>{item.name}</bdi></h4>
          <Detail item={item} codes={incoming} />
        </div>
        <span className={added.has(item.guid) ? "codes-new" : undefined}>{t(added.has(item.guid) ? "newCode" : "exists")}</span>
      </li>)}
    </ul>
  </section>
}

import { isEditorPath } from "./file-tree"

const pathOrder = new Intl.Collator("es", { numeric: true })
const normalized = (value: string) => value.normalize("NFC").toLocaleLowerCase("es")

/** Local file names only. The typed filter is never passed to the file API. */
export function matchingPaths(files: readonly { path: string }[], query: string, limit = 60) {
  const phrase = normalized(query.trim()).slice(0, 160)
  const terms = phrase.split(/\s+/)
  const ranked = new Map<string, number>()
  for (const { path } of files) {
    if (!isEditorPath(path) || ranked.has(path)) continue
    const full = normalized(path)
    if (!terms.every(term => full.includes(term))) continue
    const name = full.slice(full.lastIndexOf("/") + 1)
    const score = !phrase ? 0 : full === phrase ? 5 : name === phrase ? 4 :
      name.startsWith(phrase) ? 3 : name.includes(phrase) ? 2 : full.startsWith(phrase) ? 1 : 0
    ranked.set(path, score)
  }
  const names = [...ranked.keys()].sort((a, b) =>
    ranked.get(b)! - ranked.get(a)! || pathOrder.compare(a, b))
  return { paths: names.slice(0, Math.max(0, limit)), count: names.length }
}

import type { Element, Parent, Root, RootContent } from "hast"
import { linkedPrompts, type TurnRow } from "./linked-prompts"

export function readingPromptLinks(rows: readonly TurnRow[], chat: string | null) {
  const pairs = linkedPrompts(rows, chat, source => source === "reader.quotes")
  return new Map([...pairs].map(([answer, row]) => [answer, row.content]))
}

// Only transform visible Markdown prose, after parsing. An example inside
// code, a link, raw HTML or a URL never becomes evidence. No external links
// are created. IDs are looked up again against the matching user question.
export function markCitations() {
  return (root: Root) => {
    let count = 0
    const ids = new Set<string>()
    function visit(parent: Parent, depth: number) {
      const next: RootContent[] = []
      for (const node of parent.children) {
        if (node.type === "element" && depth < 40 && !["a", "code", "pre", "img"].includes(node.tagName)) {
          visit(node, depth + 1)
        }
        if (node.type !== "text" || count >= 120) { next.push(node); continue }
        let position = 0
        for (const match of node.value.matchAll(/\[(C\d{1,12})\]/g)) {
          if (count >= 120) break
          if (match.index > position) next.push({ type: "text", value: node.value.slice(position, match.index) })
          const id = match[1]
          ids.add(id)
          count++
          const badge: Element = { type: "element", tagName: "sup", properties: { citation: id },
            children: [{ type: "text", value: match[0] }] }
          next.push(badge)
          position = match.index + match[0].length
        }
        if (!position) next.push(node)
        else if (position < node.value.length) next.push({ type: "text", value: node.value.slice(position) })
      }
      parent.children = next
    }
    visit(root, 0)
    root.children.push({ type: "element", tagName: "aside", properties: {
      review: [...ids].join(" "), bounded: count >= 120,
    }, children: [] })
  }
}

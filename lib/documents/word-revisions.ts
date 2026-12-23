import { checkText, requireValue, type Changes, type WordAction, type WordDecision, type WordSegment } from "./model"
import { MAX_REVISION_GROUPS, remainingSegments, reviewSegments, revisionText, validateWordAction } from "./review-text"
import { all, attribute, first, WORD, type PackageData } from "./xml-package"

type Budget = { remaining: number }
const xml = "http://www.w3.org/XML/1998/namespace"

function isWord(el: Element, name: string) {
  return el.namespaceURI === WORD && el.localName === name
}

function plainRun(run: Element, deleted = false) {
  if (!isWord(run, "r") || run.children.length > 2) return false
  const [props, text] = run.children.length === 2
    ? [run.children[0], run.children[1]] : [undefined, run.children[0]]
  return text && isWord(text, deleted ? "delText" : "t") && !text.children.length &&
    (!props || (isWord(props, "rPr") &&
      !["rPrChange", "vanish", "webHidden", "specVanish", "ins", "del"].some(name => first(props, WORD, name))))
}

/** Accept decisions for simple *text* revisions only, never paragraph ends,
 * links, fields, moves, complex anchors or changes to properties. Record no
 * author/date in UI state. The original XML is untouched until export. */
export function trackableParagraph(p: Element, explicitCell = false): { revision?: WordSegment[]; revisionIds?: string[] } | null {
  const parent = p.parentElement
  if (!parent || !isWord(parent, explicitCell ? "tc" : "body") || p.children.length > 2048) return null
  const changes: WordSegment[] = []
  let runs = 0
  function add(run: Element, kind: WordSegment["kind"]) {
    if (++runs > 2048 || !plainRun(run, kind === "delete")) return false
    const text = run.lastElementChild!.textContent || ""
    if (/[\r\n\t]/.test(text)) return false
    const last = changes.at(-1)
    if (last?.kind === kind) last.text += text
    else changes.push({ kind, text })
    return true
  }
  const ids = new Set<number>()
  for (const [index, child] of Array.from(p.children).entries()) {
    if (index === 0 && isWord(child, "pPr")) {
      if (["pPrChange", "rPrChange", "ins", "del", "moveFrom", "moveTo", "t", "delText"].some(name => first(child, WORD, name))) return null
    } else if (isWord(child, "ins") || isWord(child, "del")) {
      const id = attribute(child, WORD, "id")
      if (!/^\d{1,10}$/.test(id) || ids.has(Number(id)) || !child.children.length) return null
      ids.add(Number(id))
      const kind = child.localName === "ins" ? "insert" : "delete"
      for (const run of Array.from(child.children)) if (!add(run, kind)) return null
    } else if (!add(child, "keep")) return null
  }
  if (!runs) return null
  if (!ids.size) return runs <= 512 ? {} : null
  const revision = changes.filter(part => part.text)
  return revision.some(part => part.kind !== "keep") ? { revision, revisionIds: explicitCell ? undefined : simpleGroups(p) } : null
}

function wordElement(p: Element, tag: string) {
  return p.ownerDocument.createElementNS(WORD, (p.prefix || "w") + ":" + tag)
}

function writeRun(parent: Element, original: Element, text: string, deleted: boolean, budget: Budget) {
  const run = original.cloneNode(false) as Element
  const props = original.firstElementChild
  if (props && isWord(props, "rPr")) {
    requireValue((budget.remaining -= props.outerHTML.length) >= 0, "limit")
    run.appendChild(props.cloneNode(true))
  }
  const value = wordElement(parent, deleted ? "delText" : "t")
  value.textContent = text
  if (/^\s|\s$/.test(text)) value.setAttributeNS(xml, "xml:space", "preserve")
  run.appendChild(value)
  parent.appendChild(run)
}

// Keep the paragraph and copy each run's properties on either side of a
// change. A replacement inherits the formatting at its original start.
function suggest(p: Element, segments: readonly WordSegment[], budget: Budget, nextId: () => number) {
  const source = Array.from(p.children).filter(el => isWord(el, "r"))
  requireValue(source.length && source.every(run => plainRun(run)), "unsupported")
  let run = 0, offset = 0
  const stamp = new Date().toISOString()
  let style = source[0]
  for (const node of source) node.remove()
  for (const segment of segments) {
    const { kind, text } = segment
    const target = kind === "keep" ? p : wordElement(p, kind === "insert" ? "ins" : "del")
    if (target !== p) {
      for (const [attr, value] of [["author", "SiraGPT"], ["id", String(nextId())], ["date", stamp]]) {
        target.setAttributeNS(WORD, (p.prefix || "w") + ":" + attr, value)
      }
      p.appendChild(target)
    }
    if (kind === "insert") {
      writeRun(target, style, text, false, budget)
      continue
    }
    let n = 0
    while (n < text.length) {
      const original = source[run]
      requireValue(original, "verify")
      const current = original.lastElementChild!.textContent || ""
      const take = Math.min(text.length - n, current.length - offset)
      if (take > 0) {
        if (kind === "keep" || n === 0) style = original
        const chunk = current.slice(offset, offset + take)
        requireValue(chunk === text.slice(n, n + take), "verify")
        writeRun(target, original, chunk, kind === "delete", budget)
        offset += take
        n += take
      }
      if (offset >= current.length) { run++; offset = 0 }
    }
  }
}

function markerId(el: Element) {
  return el.localName + ":" + attribute(el, WORD, "id")
}

// Offer narrower decisions only for unambiguous changes in ordinary body
// text. Adjacent independent edits must never be inferred as one replacement.
function simpleGroups(p: Element) {
  const groups: string[] = []
  let separator = "", last: Element | undefined
  for (const child of Array.from(p.children)) {
    if (isWord(child, "pPr")) {
      if (["numPr", "sectPr", "outlineLvl"].some(tag => first(child, WORD, tag))) return
      continue
    }
    if (isWord(child, "r")) {
      separator += child.lastElementChild?.textContent ?? ""
      last = undefined
      continue
    }
    if (!child.textContent?.trim()) return
    if (last) {
      if (!isWord(last, "del") || !isWord(child, "ins")) return
      for (const name of ["author", "date"]) {
        const value = attribute(last, WORD, name)
        if (!value || value !== attribute(child, WORD, name)) return
      }
      groups[groups.length - 1] += "|" + markerId(child)
    } else {
      if (groups.length && !separator.trim()) return
      groups.push(markerId(child))
      if (groups.length > MAX_REVISION_GROUPS) return
    }
    separator = ""
    last = child
  }
  return groups.length > 1 ? groups : undefined
}

function nativeChanges(p: Element) {
  return Array.from(p.children).filter(c => isWord(c, "ins") || isWord(c, "del"))
}

export function verifyPendingChanges(paragraph: Element | undefined, expected?: readonly Element[]) {
  if (!expected) return
  requireValue(paragraph, "verify")
  const found = nativeChanges(paragraph)
  requireValue(found.length === expected.length && found.every((e, i) => e.isEqualNode(expected[i])), "verify")
}

function decide(p: Element, action: Exclude<WordAction, "suggest">) {
  const pending: Element[] = []
  const selected = new Map<string, WordDecision | null>()
  if (typeof action === "object") {
    action.ids.forEach((key, i) => {
      for (const id of key.split("|")) selected.set(id, action.choices[i])
    })
  }
  for (const child of nativeChanges(p)) {
    const choice = typeof action === "object" ? selected.get(markerId(child)) : action
    requireValue(choice !== undefined, "verify")
    if (choice === null) {
      pending.push(child.cloneNode(true) as Element)
      continue
    }
    const deleted = child.localName === "del"
    if (deleted === (choice === "reject")) {
      for (const run of Array.from(child.children)) {
        if (deleted) {
          const old = run.lastElementChild!
          const text = wordElement(p, "t")
          text.textContent = old.textContent
          const spaces = old.getAttributeNS(xml, "space")
          if (spaces || /^\s|\s$/.test(text.textContent || "")) text.setAttributeNS(xml, "xml:space", spaces || "preserve")
          run.replaceChild(text, old)
        }
        p.insertBefore(run, child)
      }
    }
    child.remove()
  }
  // A wholly inserted or deleted paragraph retains its original paragraph
  // mark. Keep a valid target at that position even for the empty reading.
  if (!first(p, WORD, "t")) {
    const run = wordElement(p, "r")
    run.appendChild(wordElement(p, "t"))
    p.appendChild(run)
  }
  return pending
}

export async function applyWordReview(pkg: PackageData, actions: ReadonlyMap<number, WordAction>,
  changes: Changes, budget: Budget) {
  const expected = new Map<number, readonly WordSegment[]>()
  const pending = new Map<number, readonly Element[]>()
  requireValue(actions.size <= 500, "limit")
  const path = "word/document.xml"
  const doc = await pkg.xml(path)
  const ids = new Set<number>()
  for (const el of all(doc, WORD, "*")) {
    const id = attribute(el, WORD, "id")
    if (id) ids.add(Number(id))
  }
  let id = 0, count = 0
  function nextId() {
    requireValue(++count <= 2000, "limit")
    while (ids.has(id)) id++
    return id++
  }
  for (const [i, action] of actions) {
    const target = pkg.targets[i]
    requireValue(Number.isInteger(i) && target?.paragraph, "unsupported")
    const { paragraph, block } = target
    validateWordAction(block, action, changes.has(i))
    if (action === "suggest") {
      const text = changes.get(i)!
      checkText(text)
      requireValue(text !== block.text && !/[\r\n\t]/.test(text), "invalidValue")
      const segments = reviewSegments(block.text, text)
      requireValue(revisionText(segments, "reject") === block.text && revisionText(segments, "accept") === text, "verify")
      suggest(paragraph, segments, budget, nextId)
      expected.set(i, segments)
    } else {
      const preserved = decide(paragraph, action)
      if (typeof action === "object") {
        pending.set(i, preserved)
        if (preserved.length) expected.set(i, remainingSegments(block.revision!, action))
      }
    }
  }
  pkg.changed.add(path)
  return { expected, pending }
}

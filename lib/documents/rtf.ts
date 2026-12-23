/** Text-only RTF 1.x. Keep layout and style groups in the user's original
 * byte stream. Never render RTF as HTML, follow links, or open embedded data. */
import {
  changeRuns, checkChanges, checkText, DocumentProblem, MAX_BLOCKS, MAX_CHARS, MAX_SOURCE_BYTES,
  mime, requireValue, type EditableCopy, type TextBlock,
} from "./model"

const MAX_RUNS = 64_000
const MAX_DEPTH = 96
const MAX_CONTROLS = MAX_CHARS * 2 + 200_000
const bodyWords = new Set((
  "ansi deff adeflang deflang deflangfe deflangnp deftab viewkind viewscale fet hyphauto htmautsp formshade " +
  "paperw paperh margl margr margt margb sectd sbknone pgwsxn pghsxn marglsxn margrsxn margtsxn margbsxn sectunlocked " +
  "aftnnrlc aftnrstcont aftnstart ftnbj ftnnar ftnrstcont ftnstart sftnnar saftnnrlc pgndec nobrkwrptbl " +
  "pard plain s cs ds ts ql qr qc qj fi li ri lin rin sl slmult sb sa sbauto saauto keep keepn noline " +
  "widctlpar nowidctlpar contextualspace outlinelevel hyphpar ltrpar rtlpar tx tqc tqr tqdec tldot tlhyph tlul " +
  "b i ab ai ul ulc ulnone uld uldb ulw ulwave strike striked super sub nosupersub scaps caps outl shad " +
  "lang langfe langnp langfenp alang f af fs afs cf cb highlight kerning expnd expndtw charscalex " +
  "rtlch ltrch hich dbch loch chshdng chcfpat chcbpat up dn nofchars " +
  "brdrb brdrt brdrl brdrr brdrs brdrcf brdrw brsp brdrnone brdrnil " +
  "nofpages widowctrl margmirror facingp landscape pagebb nooverflow noaspalpha noaspnum " +
  "nouicompat docdef defformat pgnstart frelative"
).split(" "))
// Only these destinations may be opaque, and controls within them are
// checked as well. Headers, fields, drawings, tracked edits, hidden text,
// binary payloads and unknown extensions are deliberately unsupported.
const metadata = new Set((
  "fonttbl colortbl stylesheet listtable listoverridetable generator info userprops ftnsep ftnsepc aftnsep aftnsepc"
).split(" "))
const metadataWords = new Set((
  "fnil froman fswiss fmodern fscript fdecor ftech fbidi fprq fcharset falt panose cpg fname " +
  "red green blue ctint cshade sbasedon snext slink sunhideused squickformat spriority shidden " +
  "list listid listlevel listoverride listoverridecount listtemplateid levelnumbers levelfollow leveljc levelnfc leveltext levelstartat ls " +
  "title subject author manager company operator category keywords comment doccomm creatim revtim printim buptim yr mo dy hr min sec " +
  "version vern edmins nofwords nofcharsws id propname proptype staticval chftnsep upr ud"
).split(" "))
const symbols = new Map(Object.entries({
  emdash: "—", endash: "–", bullet: "•", lquote: "‘", rquote: "’", ldblquote: "“", rdblquote: "”",
  emspace: "\u2003", enspace: "\u2002", qmspace: "\u2005", line: "\n", tab: "\t",
}))
const esc: Record<string, string> = { "\\": "\\", "{": "{", "}": "}", "~": "\u00a0", "-": "\u00ad", _: "\u2011" }
const western = "€\0‚ƒ„…†‡ˆ‰Š‹Œ\0Ž\0\0‘’“”•–—˜™š›œ\0žŸ"
function decodeByte(value: number) {
  return value >= 128 && value < 160 ? western[value - 128] : String.fromCharCode(value)
}

// One code unit per source byte. Offsets stay valid for both raw ANSI and
// escaped characters, without re-encoding a single untouched byte.
function byteText(bytes: ArrayBuffer) {
  const view = new Uint8Array(bytes)
  const parts = []
  for (let i = 0; i < view.length; i += 16384) parts.push(String.fromCharCode(...view.subarray(i, i + 16384)))
  return parts.join("")
}
function toBuffer(raw: string) {
  requireValue(raw.length <= MAX_SOURCE_BYTES, "limit")
  const bytes = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
  return bytes.buffer
}
function encoded(text: string) {
  // \u uses signed UTF-16 units. No /u flag here: supplementary characters
  // must be emitted as two consecutive escapes in the file.
  return text.replace(/[\\{}\t\n]|[^\x20-\x7e]/g, ch => {
    if (ch === "\n") return "\\line "
    if (ch === "\t") return "\\tab "
    if (ch === "{" || ch === "}" || ch === "\\") return "\\" + ch
    const code = ch.charCodeAt(0)
    return "\\u" + (code < 0x8000 ? code : code - 65536) + "?"
  })
}

type Run = { start: number; end: number; text: string }
type Group = { skip: boolean; uc: number; initial: boolean; star: boolean; font?: number }

function parse(raw: string) {
  requireValue(/^\{\\rtf1\\ansi(?![a-zA-Z0-9])/.test(raw), "unsupported")
  requireValue(!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(raw), "encoding")
  const paragraphs: Run[][] = []
  const blocks: TextBlock[] = []
  const stack: Group[] = []
  let runs: Run[] = []
  let chars = 0, runCount = 0, controls = 0, i = 1
  let group: Group = { skip: false, uc: 1, initial: false, star: false }
  let finalWithoutBreak = false
  let defaultFont = 0
  const nonWestern = new Set<number>()
  const byteFonts = new Set<number>()

  function emit(start: number, text: string, fromBytes = false) {
    if (group.skip) return
    // A font can override the document code page. Explicit Unicode escapes
    // are unambiguous. Reject byte text if that font needs another decoder.
    if (fromBytes && /[^\x00-\x7f]/.test(text)) byteFonts.add(group.font ?? defaultFont)
    chars += text.length
    requireValue(chars <= MAX_CHARS, "limit")
    const prev = runs.at(-1)
    if (prev && prev.end === start) {
      prev.text += text
      prev.end = i
    } else {
      requireValue(++runCount <= MAX_RUNS, "limit")
      runs.push({ start, end: i, text })
    }
  }
  function endParagraph(offset: number) {
    requireValue(blocks.length < MAX_BLOCKS, "limit")
    const text = runs.map(r => r.text).join("")
    checkText(text)
    blocks.push({ kind: "paragraph", text, location: "P" + (blocks.length + 1) })
    paragraphs.push(runs.length ? runs : [{ start: offset, end: offset, text: "" }])
    runs = []
  }
  function escapedByte() {
    const hex = raw.slice(i, i + 2)
    requireValue(/^[0-9a-f]{2}$/i.test(hex))
    i += 2
    return Number.parseInt(hex, 16)
  }
  function fallback(width: number) {
    // Consume exactly \ucN fallback *characters*, never group boundaries or
    // instructions. LibreOffice uses e.g. \u241\'f1, other writers use \u241?.
    for (let n = 0; n < width; n++) {
      while (raw[i] === "\r" || raw[i] === "\n") i++
      const ch = raw[i++]
      requireValue(ch && ch !== "{" && ch !== "}")
      if (ch === "\\") {
        const symbol = raw[i++]
        if (symbol === "'") escapedByte()
        else requireValue(Object.hasOwn(esc, symbol), "unsupported")
      }
    }
  }

  // A numeric parameter ends at the first non-digit. In particular a
  // Unicode fallback can start with a letter, with no space delimiter.
  const word = /([a-zA-Z]{1,32})(?![a-zA-Z])(-?\d{1,10})?(?!-?\d) ?/y
  const literals = /[^\\{}\r\n]+/y
  while (i < raw.length) {
    const start = i
    const ch = raw[i++]
    if (ch === "\r" || ch === "\n") continue
    if (ch === "{") {
      requireValue(!group.star)
      requireValue(stack.length < MAX_DEPTH, "limit")
      group.initial = false
      stack.push(group)
      group = { ...group, initial: true }
      continue
    }
    if (ch === "}") {
      requireValue(!group.star)
      const parent = stack.pop()
      if (!parent) {
        requireValue(/^[\r\n]*$/.test(raw.slice(i)))
        if (runs.length) {
          finalWithoutBreak = true
          endParagraph(start)
        }
        requireValue(blocks.length > 0, "noContent")
        for (const font of byteFonts) requireValue(!nonWestern.has(font), "encoding")
        return { paragraphs, blocks, finalWithoutBreak, rootEnd: start }
      }
      group = parent
      continue
    }
    if (ch !== "\\") {
      requireValue(!group.star)
      group.initial = false
      literals.lastIndex = start
      const value = literals.exec(raw)![0]
      i = literals.lastIndex
      if (!group.skip) emit(start, value.replace(/[\x80-\x9f]/g, c => decodeByte(c.charCodeAt(0))), true)
      continue
    }
    requireValue(++controls <= MAX_CONTROLS, "limit")
    const symbol = raw[i]
    if (symbol === "*") {
      requireValue(group.initial && !group.star, "unsupported")
      group.star = true
      i++
      continue
    }
    if (symbol === "'" || Object.hasOwn(esc, symbol)) {
      requireValue(!group.star)
      group.initial = false
      i++
      const text = symbol === "'" ? decodeByte(escapedByte()) : esc[symbol]
      emit(start, text, symbol === "'")
      continue
    }
    word.lastIndex = i
    const token = word.exec(raw)
    requireValue(token, "unsupported")
    i = word.lastIndex
    const name = token[1]
    const arg = token[2] === undefined ? undefined : Number(token[2])
    if (name === "f" || name === "deff") {
      requireValue(arg !== undefined && arg >= 0 && arg <= 65535, "encoding")
      if (name === "f") group.font = arg
      else if (!group.skip) defaultFont = arg
    } else if (name === "plain") group.font = undefined
    else if (group.skip && (name === "fcharset" || name === "cpg")) {
      requireValue(group.font !== undefined && arg !== undefined, "encoding")
      if (name === "cpg" ? arg !== 1252 : arg !== 0 && arg !== 1) nonWestern.add(group.font)
    }
    if (name === "rtf") requireValue(start === 1 && arg === 1)
    else if (metadata.has(name)) {
      requireValue(group.initial, "unsupported")
      group.skip = true
    } else if (!group.skip) {
      requireValue(!group.star, "unsupported")
      if (name === "ansicpg") requireValue(arg === 1252, "encoding")
      else if (name === "uc") {
        requireValue(arg !== undefined && arg >= 0 && arg <= 4, "unsupported")
        group.uc = arg
      } else if (name === "u") {
        requireValue(arg !== undefined && arg >= -32768 && arg <= 65535, "encoding")
        fallback(group.uc)
        emit(start, String.fromCharCode(arg & 0xffff))
      } else if (name === "par") {
        requireValue(arg === undefined)
        endParagraph(start)
      } else if (symbols.has(name)) {
        requireValue(arg === undefined)
        emit(start, symbols.get(name)!)
      } else requireValue(bodyWords.has(name), "unsupported")
    } else {
      requireValue(bodyWords.has(name) || metadataWords.has(name) || symbols.has(name) ||
        name === "par" || name === "u" || name === "uc", "unsupported")
    }
    group.initial = false
    group.star = false
  }
  throw new DocumentProblem("invalid")
}

function verifiedCopy(raw: string, expected: readonly string[]) {
  const bytes = toBuffer(raw)
  const actual = parse(raw).blocks
  requireValue(actual.length === expected.length && actual.every((block, i) => block.text === expected[i]), "verify")
  return new Blob([bytes], { type: mime("rtf") })
}

export function createRtf(input: string) {
  checkText(input)
  requireValue(input.trim(), "noContent")
  const paragraphs = input.replace(/\r\n?/g, "\n").split("\n")
  requireValue(paragraphs.length <= MAX_BLOCKS, "limit")
  const header = "{\\rtf1\\ansi\\ansicpg1252\\deff0\\uc1{\\fonttbl{\\f0\\fswiss Arial;}}\\pard\\f0\\fs24 "
  const body = paragraphs.map(p => encoded(p) + "\\par\n").join("")
  return verifiedCopy(header + body + "}", paragraphs)
}

export function editRtf(bytes: ArrayBuffer): EditableCopy {
  requireValue(bytes.byteLength <= MAX_SOURCE_BYTES, "limit")
  const raw = byteText(bytes)
  const { blocks, paragraphs, rootEnd, finalWithoutBreak } = parse(raw)
  return {
    format: "rtf", blocks, skipped: 0,
    async save(changes) {
      checkChanges(blocks, changes)
      const expected = blocks.map((block, n) => changes.get(n) ?? block.text)
      const parts: string[] = []
      let offset = 0
      for (let n = 0; n < blocks.length; n++) {
        const next = expected[n]
        if (next === blocks[n].text) continue
        requireValue(!next.includes("\r"), "invalidValue")
        const runs = paragraphs[n]
        const texts = changeRuns(runs.map(run => run.text), next)
        runs.forEach((run, index) => {
          const value = texts[index]
          if (value === run.text) return
          // A new group inherits existing formatting, resets only the
          // fallback width, and delimits the edit from adjacent control words.
          parts.push(raw.slice(offset, run.start), "{\\uc1 " + encoded(value) + "}")
          offset = run.end
        })
      }
      if (finalWithoutBreak && !expected.at(-1)) {
        parts.push(raw.slice(offset, rootEnd), "\\par ")
        offset = rootEnd
      }
      parts.push(raw.slice(offset))
      return verifiedCopy(parts.join(""), expected)
    },
  }
}

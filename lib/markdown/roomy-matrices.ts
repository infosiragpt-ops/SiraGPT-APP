import type { Root } from "hast"
import type rehypeKatex from "rehype-katex"
import { visit } from "unist-util-visit"

const TALL_ROWS = "\\def\\arraystretch{1.4}"
// Full-size fractions (\dfrac, \displaystyle) are half as tall again.
const TALLER_ROWS = "\\def\\arraystretch{2.1}"
const FULL_SIZE_RE = /\\dfrac(?![a-zA-Z])|\\displaystyle(?![a-zA-Z])/
const FRACTIONS_IN_A_MATRIX_RE = /\\begin\{(?:[bBpvV]?matrix\*?|array)\}(?:(?!\\end\{)[\s\S])*?\\[dt]?frac(?![a-zA-Z])/

/**
 * rehype-katex with taller rows for matrices of fractions. KaTeX leaves no gap
 * between rows, so the 2 of «−17/2» lands on the «−11/2» of the row below.
 */
export function withRoomyMatrices(katex: typeof rehypeKatex): typeof rehypeKatex {
  return function roomyKatex(...options) {
    const draw = katex(...options)
    return (tree: Root, file) => {
      let raised = false
      visit(tree, "element", (node) => {
        const classes = node.properties.className
        if (!Array.isArray(classes) || !classes.some((name) => name === "language-math" || name === "math-display" || name === "math-inline")) return
        const source = node.children[0]
        if (source?.type !== "text" || source.value.includes("\\arraystretch") || !FRACTIONS_IN_A_MATRIX_RE.test(source.value)) return
        source.value = (FULL_SIZE_RE.test(source.value) ? TALLER_ROWS : TALL_ROWS) + source.value
        raised = true
      })
      draw(tree, file)
      // The formula keeps its own source for screen readers and for copying.
      if (raised) visit(tree, "text", (node) => {
        for (const rows of [TALL_ROWS, TALLER_ROWS]) if (node.value.startsWith(rows)) node.value = node.value.slice(rows.length)
      })
    }
  }
}

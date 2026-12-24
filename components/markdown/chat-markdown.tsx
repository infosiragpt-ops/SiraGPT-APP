"use client"

import * as React from "react"
import ReactMarkdown, { type Options } from "react-markdown"
import type { Root } from "hast"
import { visit } from "unist-util-visit"
import { buildMarkdownRehypePlugins } from "@/lib/markdown-plugins"
import { withRoomyMatrices } from "@/lib/markdown/roomy-matrices"

export { markdownRemarkPlugins } from "@/lib/markdown-plugins"

// Match rehype-katex on the already sanitized tree. Never interpret a
// dollar sign in a URL, a price or an ordinary code sample as a request.
function mathSource() {
  return (tree: Root) => {
    visit(tree, "element", node => {
      const classes = node.properties.className
      if (!Array.isArray(classes) || !classes.some(name =>
        name === "language-math" || name === "math-display" || name === "math-inline")) return
      let text = ""
      visit(node, "text", child => { text += child.value })
      // A custom marker created only here, after sanitization. Render TeX as
      // plain text even if a raw HTML math node contained links or images.
      node.tagName = "sira-math-source"
      node.properties = {}
      node.children = [{ type: "text", value: text }]
    })
    return undefined
  }
}

export const markdownRehypePlugins = buildMarkdownRehypePlugins(mathSource)
type Plugins = typeof markdownRehypePlugins
const MathReady = React.createContext<(plugins: Plugins) => void>(() => {})
let ready: Plugins | undefined
let loading: Promise<Plugins> | undefined

function loadMath() {
  return loading ??= import("rehype-katex").then(({ default: katex }) => {
    ready = buildMarkdownRehypePlugins(withRoomyMatrices(katex))
    return ready
  }).catch(error => {
    loading = undefined
    throw error
  })
}

function FormulaSource({ children }: React.PropsWithChildren) {
  const notify = React.useContext(MathReady)
  React.useEffect(() => {
    let mounted = true
    // Leave readable text on failure. A later formula can make a fresh
    // attempt, without a timer or an automatic retry in the current row.
    void loadMath().then(plugins => { if (mounted) notify(plugins) }, () => {})
    return () => { mounted = false }
  }, [notify])
  return <span dir="ltr" className="whitespace-pre-wrap font-mono">{children}</span>
}

// Keep the article, copy handlers and ordinary Markdown mounted. Only a
// block with a live formula re-renders through the full canonical pipeline.
export default function ChatMarkdown({ components, rehypePlugins, ...props }: Options) {
  const [plugins, setPlugins] = React.useState(() => ready)
  const renderers = React.useMemo(() => ({ ...components, "sira-math-source": FormulaSource }), [components])
  return (
    <MathReady.Provider value={setPlugins}>
      <ReactMarkdown {...props} components={renderers} rehypePlugins={plugins ?? rehypePlugins} />
    </MathReady.Provider>
  )
}

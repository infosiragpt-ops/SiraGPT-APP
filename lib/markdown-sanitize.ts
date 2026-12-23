import rehypeKatex from "rehype-katex"
import { buildMarkdownRehypePlugins } from "./markdown-plugins"

export { markdownRemarkPlugins, markdownSanitizeSchema } from "./markdown-plugins"

// Keep the synchronous contract for server rendering and other rich readers.
export const markdownRehypePlugins = buildMarkdownRehypePlugins(rehypeKatex)

/**
 * Nested file tree from coding-sandbox listFiles entries.
 */

export type FileTreeNode = {
  name: string
  path: string
  kind: "file" | "dir"
  children?: FileTreeNode[]
  score?: number
}

export type RepoMapHintLike = {
  name?: string
  path: string
  kind?: string
  score?: number
}

export type CodingFileLike = {
  path: string
  size?: number
}

/** Match the project runner's supported paths. Do not normalize or trim:
 * two visually equivalent names on disk can still be different files. */
const hidden = /(?:^|[\/_.-])(?:credentials?|secrets?|passwords?|tokens?|private.?key|api.?keys?|id_rsa)(?:[\/_.-]|$)/i

/** Keep the same protected paths out of both multi-file review tools. */
export function reviewablePath(path: string) {
  return isEditorPath(path) && !hidden.test(path) &&
    !path.split("/").some(part => part.startsWith(".") || /^(node_modules|build|dist|coverage|vendor|target|__pycache__)$/i.test(part))
}

export function isEditorPath(path: string) {
  if (!path || path.length > 500 || path !== path.trim() ||
      /^[A-Za-z]:|[\\\u0000-\u001f\u007f\ufffd\u202a-\u202e\u2066-\u2069]/.test(path)) return false
  const parts = path.split("/")
  const base = parts[parts.length - 1]
  return !parts.some(name => !name || name === "." || name === ".." || /^(?:\.git$|\.ssh$|\.sira-editor-)/i.test(name))
    && (!/^\.env(?:\.|$)/i.test(base) || base === ".env.example")
    && !/^id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?$/i.test(base)
    && !/\.(?:pem|key)$/i.test(base)
}

export function buildFileTree(files: CodingFileLike[]): FileTreeNode[] {
  const root: FileTreeNode[] = []
  const paths = new Set<string>()

  for (const file of files) {
    const rel = file.path
    if (!isEditorPath(rel) || paths.has(rel)) continue
    paths.add(rel)
    const parts = rel.split("/")
    const fileName = parts.pop()
    if (!fileName) continue
    const dirList = parts.length === 0 ? root : walkDirs(root, parts)
    dirList.push({
      name: fileName,
      path: rel,
      kind: "file",
    })
  }

  return sortTree(root)
}

function walkDirs(root: FileTreeNode[], parts: string[]): FileTreeNode[] {
  let current = root
  let prefix = ""
  for (const name of parts) {
    prefix = prefix ? `${prefix}/${name}` : name
    let node = current.find((item) => item.name === name && item.kind === "dir")
    if (!node) {
      node = { name, path: prefix, kind: "dir", children: [] }
      current.push(node)
    } else {
      node.path = prefix
      node.children = node.children || []
    }
    current = node.children as FileTreeNode[]
  }
  return current
}

function sortTree(nodes: FileTreeNode[]): FileTreeNode[] {
  const copy = [...nodes].sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "dir" ? -1 : 1
    return a.name.localeCompare(b.name)
  })
  for (const node of copy) {
    if (node.children) node.children = sortTree(node.children)
  }
  return copy
}

const LANGUAGE_ALIAS: Record<string, string> = {
  ts: "typescript",
  tsx: "typescript",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  json: "json",
  md: "markdown",
  css: "css",
  html: "html",
  htm: "html",
  py: "python",
  go: "go",
  rs: "rust",
  yml: "yaml",
  yaml: "yaml",
  sh: "shell",
  bash: "shell",
}

export function languageFromPath(filePath: string): string {
  const base = String(filePath || "").split("/").pop() || ""
  const ext = base.includes(".") ? base.slice(base.lastIndexOf(".") + 1).toLowerCase() : ""
  return LANGUAGE_ALIAS[ext] || "plaintext"
}

/**
 * Attach repo-map scores to matching file nodes. Dirs inherit the max
 * child score. Does not invent chrome — the shell decides what to render.
 */
export function applyMapHints(tree: FileTreeNode[], hints: RepoMapHintLike[]): FileTreeNode[] {
  const scores = new Map<string, number>()
  for (const hint of hints || []) {
    const filePath = String(hint.path || "").replace(/^\/+/, "")
    if (!filePath) continue
    const next = Number(hint.score)
    if (!Number.isFinite(next)) continue
    const prev = scores.get(filePath)
    if (prev == null || next > prev) scores.set(filePath, next)
  }

  function walk(nodes: FileTreeNode[]): FileTreeNode[] {
    return nodes.map((node) => {
      const children = node.children ? walk(node.children) : undefined
      let score = scores.get(node.path)
      if (children && children.length) {
        const childMax = children.reduce((max, child) => Math.max(max, child.score ?? 0), 0)
        score = Math.max(score ?? 0, childMax)
      }
      return { ...node, children, score }
    })
  }

  return walk(tree)
}

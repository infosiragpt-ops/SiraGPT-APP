/**
 * server/agents/tools — real tool executor for the Enterprise Agents SDK.
 *
 * File tools, public web search and page reading scoped to a session.
 * Only text files with safe archive paths can be created or modified.
 * Command execution and subagents stay disabled.
 */

import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  linkSync,
  renameSync,
  unlinkSync,
  readdirSync,
  statSync,
  lstatSync,
  realpathSync,
} from "fs"
import { join, resolve, relative, dirname, sep } from "path"
import { tmpdir } from "os"
import { createHash, randomBytes } from "crypto"
import { readResponseCapped, safeFetch } from "./safe-network"

const MAX_READ_BYTES = 512 * 1024
const MAX_PAGE_CHARS = 11_000
const MAX_FILES = 100
const MAX_TOTAL_BYTES = 8 * 1024 * 1024
const MAX_WRITE_BYTES = 512 * 1024
const MAX_GREP_HITS = 80
const MAX_GLOB_HITS = 200
const MAX_FETCH_BYTES = 120_000
const MAX_FETCH_MS = 12_000

export const AGENT_TOOL_NAMES = [
  "read",
  "write",
  "edit",
  "bash",
  "glob",
  "grep",
  "web_search",
  "web_fetch",
  "spawn_subagent",
] as const

export type AgentToolName = (typeof AGENT_TOOL_NAMES)[number]

export interface ToolResult {
  ok: boolean
  observation: string
  summary?: string
}

export interface AgentWorkspace {
  signal?: AbortSignal
  revisions?: Map<string, string>
  sessionId: string
  root: string
}

function safeId(raw?: string): string {
  const cleaned = String(raw || "")
    .replace(/[^a-zA-Z0-9_-]/g, "")
    .slice(0, 48)
  if (cleaned.length >= 8) return cleaned
  return randomBytes(8).toString("hex")
}

function ownerDirectory(ownerId?: string) {
  const normalizedOwnerId = String(ownerId || "").trim()
  if (!normalizedOwnerId) throw new Error("workspace owner required")
  return createHash("sha256")
    .update("siragpt-agent-owner:v1\0")
    .update(normalizedOwnerId)
    .digest("hex")
    .slice(0, 32)
}

export function createWorkspace(sessionId?: string, ownerId?: string): AgentWorkspace {
  const ownerNamespace = ownerDirectory(ownerId)
  let effectiveId = safeId(sessionId)
  const base = join(tmpdir(), "siragpt-agent-sessions")
  mkdirSync(base, { recursive: true })
  if (lstatSync(base).isSymbolicLink()) throw new Error("unsafe workspace base")
  const ownerRoot = join(base, ownerNamespace)
  if (existsSync(ownerRoot) && (lstatSync(ownerRoot).isSymbolicLink() || !lstatSync(ownerRoot).isDirectory())) {
    throw new Error("unsafe workspace owner root")
  }
  mkdirSync(ownerRoot, { recursive: true, mode: 0o700 })
  const baseReal = realpathSync(base)
  const ownerReal = realpathSync(ownerRoot)
  const expectedOwnerReal = join(baseReal, ownerNamespace)
  if (ownerReal !== expectedOwnerReal || (ownerReal !== baseReal && !ownerReal.startsWith(baseReal + sep))) {
    throw new Error("unsafe workspace owner root")
  }
  let root = join(ownerRoot, effectiveId)
  try {
    if (existsSync(root) && (lstatSync(root).isSymbolicLink() || !lstatSync(root).isDirectory())) {
      throw new Error("unsafe workspace root")
    }
    mkdirSync(root, { recursive: true, mode: 0o700 })
    const rootReal = realpathSync(root)
    if (rootReal !== ownerReal && !rootReal.startsWith(ownerReal + sep)) throw new Error("workspace escaped owner")
    if (rootReal !== baseReal && !rootReal.startsWith(baseReal + sep)) throw new Error("workspace escaped base")
    root = rootReal
  } catch {
    // A user-controlled session id must never reuse a planted symlink or file.
    const fallbackId = randomBytes(12).toString("hex")
    effectiveId = fallbackId
    const fallbackRoot = join(ownerRoot, fallbackId)
    mkdirSync(fallbackRoot, { recursive: true, mode: 0o700 })
    const fallbackReal = realpathSync(fallbackRoot)
    if (fallbackReal !== ownerReal && !fallbackReal.startsWith(ownerReal + sep)) throw new Error("workspace escaped owner")
    if (fallbackReal !== baseReal && !fallbackReal.startsWith(baseReal + sep)) throw new Error("workspace escaped base")
    root = fallbackReal
  }
  return { sessionId: effectiveId, root }
}

/** Resolve a user-supplied path strictly inside the workspace root. */
function resolveInRoot(root: string, filePath: string): string | null {
  if (!filePath || typeof filePath !== "string" || /[\\:\x00-\x1f\x7f]/u.test(filePath)) return null
  const cleaned = filePath.trim()
  if (!cleaned) return null
  // Treat absolute paths as relative to the sandbox root.
  const candidate = cleaned.startsWith("/") ? cleaned.slice(1) : cleaned
  const rootAbs = resolve(root)
  const abs = resolve(rootAbs, candidate)
  const rel = relative(rootAbs, abs)
  if (rel.startsWith("..") || rel === ".." || (rel !== "" && resolve(rootAbs, rel) !== abs)) return null
  if (abs !== rootAbs && !abs.startsWith(rootAbs + sep)) return null

  let rootReal: string
  try {
    rootReal = realpathSync(rootAbs)
    if (lstatSync(rootAbs).isSymbolicLink()) return null
  } catch {
    return null
  }

  // Inspect every existing component with lstat. realpath containment alone
  // would still allow a symlink that happens to point back inside the root.
  let cursor = rootAbs
  for (const part of rel ? rel.split(sep) : []) {
    cursor = join(cursor, part)
    try {
      if (lstatSync(cursor).isSymbolicLink()) return null
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") break
      return null
    }
  }

  // For a new write, resolve the nearest existing parent so a symlinked
  // parent cannot redirect mkdir/write outside the sandbox.
  let existing = abs
  while (existing !== rootAbs) {
    try {
      const real = realpathSync(existing)
      if (real !== rootReal && !real.startsWith(rootReal + sep)) return null
      break
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return null
      existing = dirname(existing)
    }
  }
  return abs
}

function truncate(text: string, max: number): string {
  if (text.length <= max) return text
  return text.slice(0, max) + `\n…[+${text.length - max} chars]`
}

function walkFiles(root: string, dir: string, acc: string[], max: number): void {
  if (acc.length >= max) return
  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return
  }
  for (const name of entries) {
    if (acc.length >= max) return
    if (excludedName(name)) continue
    const full = join(dir, name)
    let st
    try {
      const lst = lstatSync(full)
      if (lst.isSymbolicLink()) continue
      st = statSync(full)
    } catch {
      continue
    }
    if (st.isDirectory()) walkFiles(root, full, acc, max)
    else if (st.isFile()) acc.push(relative(root, full).split(sep).join("/"))
  }
}

function excludedName(name: string) {
  return name.startsWith(".saving-") || ["node_modules", ".git", ".next", "dist"].includes(name)
}

function validArchivePath(file: string) {
  const parts = file.split("/")
  return file.length <= 512 && parts.length <= 32 && parts.every(part =>
    part && part !== "." && part !== ".." && !excludedName(part) && part === part.trim()
    && Buffer.byteLength(part) <= 255 && !/[\\:*?"<>|\x00-\x1F\x7F]/.test(part),
  )
}

// Bounded wildcard matching. User patterns are data, never JS expressions.
// A row stores which prefixes of the path the pattern has matched so far.
function matchGlob(file: string, pattern: string): boolean {
  if (file.length > 512) return false
  let row = new Uint8Array(file.length + 1)
  row[0] = 1
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]
    const deep = c === "*" && pattern[i + 1] === "*"
    if (deep) i++
    const dirs = deep && pattern[i + 1] === "/"
    if (dirs) i++
    const next = new Uint8Array(row.length)
    if (c === "*") {
      next[0] = row[0]
      let any = row[0]
      for (let j = 1; j < row.length; j++) {
        const slash = file[j - 1] === "/"
        const extend = dirs ? slash && any : (deep || !slash) && next[j - 1]
        next[j] = row[j] || Number(extend)
        any ||= row[j]
      }
    } else {
      for (let j = 1; j < row.length; j++) {
        if (c === "?" ? file[j - 1] !== "/" : c === file[j - 1]) next[j] = row[j - 1]
      }
    }
    row = next
  }
  return Boolean(row[file.length])
}

async function webSearch(query: string, signal?: AbortSignal): Promise<ToolResult> {
  const q = String(query || "").trim()
  if (!q) return { ok: false, observation: "Error: query vacío.", summary: "empty query" }

  // DuckDuckGo Instant Answer (no key). Best-effort research surface.
  const url =
    "https://api.duckduckgo.com/?q=" +
    encodeURIComponent(q) +
    "&format=json&no_html=1&skip_disambig=1"
  try {
    const { response: res } = await safeFetch(url, {
      signal,
      headers: { "User-Agent": "SiraGPT-AgentsSDK/0.2 (+https://siragpt.com)" },
    }, { maxRedirects: 2, timeoutMs: MAX_FETCH_MS })
    if (!res.ok) {
      try { await res.body?.cancel() } catch { /* response already ended */ }
      return {
        ok: false,
        summary: `http ${res.status}`,
        observation: `web_search falló con HTTP ${res.status}. Reformula la query o usa web_fetch con una URL conocida.`,
      }
    }
    const body = await readResponseCapped(res, MAX_FETCH_BYTES, signal)
    if (body.truncated) {
      return { ok: false, summary: "response too large", observation: "web_search excedió el límite de respuesta." }
    }
    const data = JSON.parse(body.text) as {
      AbstractText?: string
      AbstractURL?: string
      Heading?: string
      RelatedTopics?: Array<{ Text?: string; FirstURL?: string; Topics?: Array<{ Text?: string; FirstURL?: string }> }>
      Results?: Array<{ Text?: string; FirstURL?: string }>
    }
    const lines: string[] = []
    if (data.Heading) lines.push(`# ${data.Heading}`)
    if (data.AbstractText) {
      lines.push(data.AbstractText)
      if (data.AbstractURL) lines.push(`Fuente: ${data.AbstractURL}`)
    }
    const related: string[] = []
    for (const t of data.RelatedTopics || []) {
      if (t.Text && t.FirstURL) related.push(`- ${t.Text} (${t.FirstURL})`)
      for (const st of t.Topics || []) {
        if (st.Text && st.FirstURL) related.push(`- ${st.Text} (${st.FirstURL})`)
      }
    }
    for (const r of data.Results || []) {
      if (r.Text && r.FirstURL) related.push(`- ${r.Text} (${r.FirstURL})`)
    }
    if (related.length) {
      lines.push("", "Resultados relacionados:")
      lines.push(...related.slice(0, 12))
    }
    if (!data.AbstractText?.trim() && !related.length) {
      return {
        ok: false,
        summary: "sin resultados verificables",
        observation:
          `Sin abstracto para "${q}". Intenta web_fetch sobre una URL concreta o reformula la búsqueda.`,
      }
    }
    return { ok: true, summary: `${related.length} hits`, observation: lines.join("\n") }
  } catch (err) {
    signal?.throwIfAborted()
    return {
      ok: false,
      summary: "network error",
      observation: `web_search error: ${String((err as Error)?.message || err)}`,
    }
  }
}

async function webFetch(url: string, signal?: AbortSignal): Promise<ToolResult> {
  const u = String(url || "").trim()
  if (!/^https?:\/\//i.test(u)) {
    return { ok: false, observation: "Error: URL debe ser http(s).", summary: "bad url" }
  }
  try {
    const { response: res, finalUrl, redirects } = await safeFetch(u, {
      signal,
      headers: { "User-Agent": "SiraGPT-AgentsSDK/0.2 (+https://siragpt.com)", Accept: "text/html,application/json,text/plain,*/*" },
    }, { maxRedirects: 4, timeoutMs: MAX_FETCH_MS })
    const ctype = res.headers.get("content-type") || ""
    const body = await readResponseCapped(res, MAX_FETCH_BYTES, signal)
    const sliced = body.text
    // Strip tags for HTML to keep token cost down.
    let text = sliced
    if (ctype.includes("html")) {
      text = sliced
        .replace(/<script[\s\S]*?<\/script>/gi, " ")
        .replace(/<style[\s\S]*?<\/style>/gi, " ")
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim()
    }
    return {
      ok: res.ok,
      summary: `HTTP ${res.status} · ${ctype.split(";")[0] || "unknown"}${redirects ? ` · ${redirects} redirects` : ""}`,
      observation: `HTTP ${res.status} ${res.statusText}\nURL final: ${finalUrl}\nContent-Type: ${ctype}\n\n${truncate(text, MAX_FETCH_BYTES)}${body.truncated ? `\n…[respuesta limitada a ${MAX_FETCH_BYTES} bytes]` : ""}`,
    }
  } catch (err) {
    signal?.throwIfAborted()
    return {
      ok: false,
      summary: "fetch error",
      observation: `web_fetch error: ${String((err as Error)?.message || err)}`,
    }
  }
}

function saveText(workspace: AgentWorkspace, abs: string, text: string, before: string | null) {
  const bytes = Buffer.from(text, "utf8")
  if (bytes.toString("utf8") !== text) throw new Error("invalid_utf8")
  const name = relative(workspace.root, abs).split(sep).join("/")
  if (!validArchivePath(name)) throw new Error("archive_path")
  // Refuse the operation before publishing any byte if the resulting
  // workspace could not be exported with the same archive policy.
  const files = listWorkspaceFiles(workspace, MAX_FILES + 1).filter(file => file !== name)
  if (files.length >= MAX_FILES) throw new Error("archive_limit")
  let total = bytes.length
  for (const file of files) {
    const stat = lstatSync(join(workspace.root, file))
    if (!validArchivePath(file) || !stat.isFile() || stat.nlink !== 1 || stat.size > MAX_WRITE_BYTES) throw new Error("archive_path")
    total += stat.size
    if (total > MAX_TOTAL_BYTES) throw new Error("archive_limit")
  }
  const dir = dirname(abs)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  if (resolveInRoot(workspace.root, name) !== abs) throw new Error("invalid_path")
  const tmp = join(dir, ".saving-" + randomBytes(16).toString("hex"))
  workspace.signal?.throwIfAborted()
  let staged = false
  try {
    writeFileSync(tmp, bytes, { flag: "wx", mode: 0o600 })
    staged = true
    if (!readFileSync(tmp).equals(bytes)) throw new Error("staging_failed")
    if (resolveInRoot(workspace.root, name) !== abs) throw new Error("invalid_path")
    workspace.signal?.throwIfAborted()
    if (before === null) {
      // An exclusive create must never overwrite a file that appeared
      // between the initial lookup and publication of these bytes.
      linkSync(tmp, abs)
    } else {
      if (sha256(readFileSync(abs)) !== before) throw new Error("stale_read")
      renameSync(tmp, abs)
      staged = false
    }
    if (!readFileSync(abs).equals(bytes)) throw new Error("readback_failed")
    workspace.revisions?.set(abs, sha256(bytes))
  } finally {
    if (staged) unlinkSync(tmp)
  }
}

function staleRead(): ToolResult {
  return { ok: false, observation: "Vuelve a leer la versión actual del archivo antes de modificarlo.", summary: "precondition failed" }
}

function saveError(error: unknown): ToolResult {
  switch ((error as Error)?.message) {
    case "stale_read": return staleRead()
    case "archive_path": return { ok: false, observation: "La ruta no es compatible con el ZIP. Usa una ruta corta dentro del proyecto.", summary: "path denied" }
    case "archive_limit": return { ok: false, observation: "El proyecto debe tener como máximo 100 archivos y ocupar hasta 8 MiB.", summary: "archive limit" }
    default: return { ok: false, observation: "No se pudo verificar la escritura. Relee el archivo antes de continuar.", summary: "write error" }
  }
}

function regularText(abs: string): Buffer | null {
  const st = lstatSync(abs)
  if (!st.isFile() || st.nlink !== 1 || st.size > MAX_READ_BYTES) return null
  const data = readFileSync(abs)
  if (data.length !== st.size || data.includes(0) || !Buffer.from(data.toString("utf8")).equals(data)) return null
  return data
}

function unreadable(): ToolResult {
  return { ok: false, observation: "Se requiere un archivo de texto UTF-8 de hasta 512 KiB.", summary: "invalid file" }
}

// Use UTF-16 offsets for pagination, never cut a surrogate pair.
function pageEnd(text: string, end: number) {
  return end < text.length && /[\uDC00-\uDFFF]/.test(text[end]) ? end - 1 : Math.min(end, text.length)
}

export async function executeTool(
  name: string,
  argsRaw: string | Record<string, unknown>,
  workspace: AgentWorkspace,
  allowedTools?: ReadonlySet<string>,
): Promise<ToolResult> {
  workspace.signal?.throwIfAborted()
  if (allowedTools && !allowedTools.has(name)) {
    return { ok: false, observation: `Error: herramienta no permitida para este agent role: "${name}".`, summary: "tool denied" }
  }
  let args: Record<string, unknown> = {}
  try {
    args = typeof argsRaw === "string" ? (JSON.parse(argsRaw || "{}") as Record<string, unknown>) : argsRaw || {}
  } catch {
    return { ok: false, observation: "Error: argumentos JSON inválidos.", summary: "bad json" }
  }

  if (!args || typeof args !== "object" || Array.isArray(args)) {
    return { ok: false, observation: "Argumentos inválidos.", summary: "bad args" }
  }
  switch (name) {
    case "read": {
      const abs = resolveInRoot(workspace.root, String(args.file_path || args.path || ""))
      if (!abs) return { ok: false, observation: "Error: ruta fuera del sandbox.", summary: "path denied" }
      if (!existsSync(abs)) return { ok: false, observation: `Error: no existe ${args.file_path}`, summary: "not found" }
      try {
        const buf = regularText(abs)
        if (!buf) return unreadable()
        const text = buf.toString("utf8")
        const start = Number(args.offset ?? 0)
        if (!Number.isSafeInteger(start) || start < 0 || start > text.length || pageEnd(text, start) !== start) {
          return { ok: false, observation: "Usa el desplazamiento indicado por la lectura anterior.", summary: "bad offset" }
        }
        const end = pageEnd(text, start + MAX_PAGE_CHARS)
        const hash = sha256(buf)
        workspace.revisions?.set(abs, hash)
        const more = end < text.length ? " • continúa con offset=\"" + end + "\"" : ""
        return {
          ok: true, summary: String(buf.length) + " bytes",
          observation: "SHA-256 " + hash + more + "\n" + text.slice(start, end),
        }
      } catch {
        return { ok: false, observation: "No se pudo leer el archivo.", summary: "read error" }
      }
    }

    case "write": {
      const abs = resolveInRoot(workspace.root, String(args.file_path || args.path || ""))
      if (!abs) return { ok: false, observation: "Error: ruta fuera del sandbox.", summary: "path denied" }
      if (typeof args.content !== "string" || args.content.includes("\0")) return unreadable()
      const content = args.content
      if (Buffer.byteLength(content, "utf8") > MAX_WRITE_BYTES) {
        return { ok: false, observation: `Error: contenido > ${MAX_WRITE_BYTES} bytes.`, summary: "too large" }
      }
      try {
        const expectedHash = readExpectedHash(args)
        const exists = existsSync(abs)
        const before = exists ? regularText(abs) : null
        if (exists && !before) return unreadable()
        if (before && workspace.revisions && before.toString("utf8").length > MAX_PAGE_CHARS) {
          return { ok: false, observation: "El archivo ocupa varias páginas. Usa edit para cambios puntuales sin perder texto.", summary: "use edit" }
        }
        const beforeHash = before ? sha256(before) : null
        if (expectedHash && beforeHash !== expectedHash) return staleRead()
        if (workspace.revisions && (workspace.revisions.get(abs) ?? null) !== beforeHash) return staleRead()
        saveText(workspace, abs, content, beforeHash)
        return {
          ok: true,
          summary: `wrote ${Buffer.byteLength(content, "utf8")} bytes`,
          observation: `Archivo escrito: ${relative(workspace.root, abs).split(sep).join("/")} (${Buffer.byteLength(content, "utf8")} bytes)`,
        }
      } catch (err) {
        return saveError(err)
      }
    }

    case "edit": {
      const abs = resolveInRoot(workspace.root, String(args.file_path || args.path || ""))
      if (!abs) return { ok: false, observation: "Error: ruta fuera del sandbox.", summary: "path denied" }
      if (!existsSync(abs)) return { ok: false, observation: `Error: no existe ${args.file_path}`, summary: "not found" }
      const oldStr = String(args.old_string ?? "")
      if (typeof args.new_string !== "string" || args.new_string.includes("\0")) return unreadable()
      const newStr = args.new_string
      if (!oldStr) return { ok: false, observation: "Error: old_string vacío.", summary: "empty old_string" }
      try {
        const bytes = regularText(abs)
        if (!bytes) return unreadable()
        const current = bytes.toString("utf8")
        const currentHash = sha256(bytes)
        const expectedHash = readExpectedHash(args)
        if (expectedHash && expectedHash !== currentHash) {
          return { ok: false, observation: "Error: hash de precondición no coincide; relee el archivo.", summary: "precondition failed" }
        }
        if (workspace.revisions && workspace.revisions.get(abs) !== currentHash) return staleRead()
        const first = current.indexOf(oldStr)
        if (first < 0) {
          return {
            ok: false,
            observation: "Error: old_string no encontrado en el archivo. Relee el archivo.",
            summary: "no match",
          }
        }
        if (current.indexOf(oldStr, first + 1) !== -1) {
          return {
            ok: false,
            observation: "El texto se repite. Incluye más contexto para identificar una única coincidencia.",
            summary: "ambiguous match",
          }
        }
        const next = current.slice(0, first) + newStr + current.slice(first + oldStr.length)
        if (Buffer.byteLength(next, "utf8") > MAX_WRITE_BYTES) {
          return { ok: false, observation: `Error: contenido > ${MAX_WRITE_BYTES} bytes.`, summary: "too large" }
        }
        saveText(workspace, abs, next, currentHash)
        return {
          ok: true,
          summary: "1 replacement",
          observation: `Editado: ${relative(workspace.root, abs).split(sep).join("/")}`,
        }
      } catch (err) {
        return saveError(err)
      }
    }

    case "bash": {
      return { ok: false, observation: "Error: bash deshabilitado; no existe un boundary aislado atestado.", summary: "bash denied" }
    }

    case "glob": {
      const pattern = String(args.pattern || "**/*")
      if (pattern.length > 256) return { ok: false, observation: "Usa un patrón más corto.", summary: "pattern limit" }
      const files: string[] = []
      walkFiles(workspace.root, workspace.root, files, MAX_GLOB_HITS * 4)
      const hits = files.filter((f) => matchGlob(f, pattern)).slice(0, MAX_GLOB_HITS)
      return {
        ok: true,
        summary: `${hits.length} files`,
        observation: hits.length ? hits.join("\n") : `(sin coincidencias para ${pattern})`,
      }
    }

    case "grep": {
      const pattern = String(args.pattern || "")
      if (!pattern) return { ok: false, observation: "Error: pattern vacío.", summary: "empty pattern" }
      if (pattern.length > 512) return { ok: false, observation: "Usa una búsqueda más corta.", summary: "pattern limit" }
      const needle = pattern.toLowerCase()
      const searchRoot = resolveInRoot(workspace.root, String(args.path || "."))
      if (!searchRoot) return { ok: false, observation: "Error: ruta fuera del sandbox o contiene symlink.", summary: "path denied" }
      const files: string[] = []
      if (existsSync(searchRoot) && !lstatSync(searchRoot).isSymbolicLink() && statSync(searchRoot).isFile()) {
        files.push(relative(workspace.root, searchRoot).split(sep).join("/"))
      } else {
        walkFiles(workspace.root, searchRoot, files, 500)
      }
      const hits: string[] = []
      for (const rel of files) {
        if (hits.length >= MAX_GREP_HITS) break
        const abs = join(workspace.root, rel)
        try {
          const bytes = regularText(abs)
          if (!bytes) continue
          const text = bytes.toString("utf8")
          const lines = text.split("\n")
          for (let i = 0; i < lines.length; i++) {
            if (hits.length >= MAX_GREP_HITS) break
            if (lines[i].toLowerCase().includes(needle)) hits.push(`${rel}:${i + 1}:${lines[i].slice(0, 240)}`)
          }
        } catch {
          /* skip binary/unreadable */
        }
      }
      return {
        ok: true,
        summary: `${hits.length} hits`,
        observation: hits.length ? hits.join("\n") : `(sin coincidencias para ${pattern})`,
      }
    }

    case "web_search":
      return webSearch(String(args.query || ""), workspace.signal)

    case "web_fetch":
      return webFetch(String(args.url || ""), workspace.signal)

    case "spawn_subagent": {
      return {
        ok: false,
        observation: "Error: spawn_subagent deshabilitado; no existe un boundary aislado atestado.",
        summary: "subagent denied",
      }
    }

    default:
      return {
        ok: false,
        observation: `Error: herramienta desconocida "${name}".`,
        summary: "unknown tool",
      }
  }
}

export function workspaceFingerprint(workspace: AgentWorkspace): string {
  const files: string[] = []
  walkFiles(workspace.root, workspace.root, files, 50)
  return createHash("sha1").update(files.join("|")).digest("hex").slice(0, 12)
}

export function getEffectiveToolAllowSet(toolConfig: Record<string, boolean>): ReadonlySet<string> {
  return new Set(AGENT_TOOL_NAMES.filter((name) =>
    name !== "bash" && name !== "spawn_subagent" && toolConfig[name] === true,
  ))
}

function sha256(value: Buffer): string {
  return createHash("sha256").update(value).digest("hex")
}

function readExpectedHash(args: Record<string, unknown>): string | null {
  const raw = args.expected_sha256 ?? args.expected_hash
  if (raw === undefined || raw === null || raw === "") return null
  const hash = String(raw).trim().toLowerCase()
  return /^[a-f0-9]{64}$/.test(hash) ? hash : "invalid"
}

export function listWorkspaceFiles(workspace: AgentWorkspace, max = 100): string[] {
  const files: string[] = []
  walkFiles(workspace.root, workspace.root, files, max)
  return files
}

// A download must never create, reassign or seed a missing workspace.
export function existingWorkspace(sessionId: string, ownerId: string): AgentWorkspace | null {
  if (!ownerId || !/^[a-zA-Z0-9_-]{8,48}$/.test(sessionId)) return null
  try {
    const base = join(tmpdir(), "siragpt-agent-sessions")
    const root = resolveInRoot(base, ownerDirectory(ownerId) + "/" + sessionId)
    if (!root || !lstatSync(root).isDirectory()) return null
    return { sessionId, root }
  } catch {
    return null
  }
}

// Only bounded, regular files from discovery can enter the archive. Read
// the bytes once, then bind the download to the exact revision shown in UI.
export function inspectWorkspace(workspace: AgentWorkspace) {
  const entries = new Map<string, Buffer>()
  const hash = createHash("sha256").update(workspace.sessionId + "\0")
  const files = listWorkspaceFiles(workspace, MAX_FILES + 1).sort()
  if (files.length > MAX_FILES) throw new Error("archive_limit")
  let size = 0
  for (const file of files) {
    const abs = resolveInRoot(workspace.root, file)
    if (!abs || !validArchivePath(file)) throw new Error("archive_path")
    const stat = lstatSync(abs)
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_WRITE_BYTES) throw new Error("archive_file")
    const data = readFileSync(abs)
    size += data.length
    if (size > MAX_TOTAL_BYTES || stat.size !== data.length) throw new Error("archive_limit")
    entries.set(file, data)
    hash.update(JSON.stringify([file, sha256(data)]))
  }
  return { entries, revision: hash.digest("hex"), size }
}

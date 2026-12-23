import { isEditorPath } from "../agentes-coding/file-tree"
import { EDITOR_MAX_BYTES } from "../agentes-coding/editor-merge"

// A pending event carries a descriptor only. Both texts live in the
// authenticated, short-lived preview, never in the trace or chat state.
type ReviewIdentity = Readonly<{
  permissionId: string
  chatId: string
  projectId: string
  output: string
  bytes: number
}>

const actions = ["project_exec", "project_preview_start", "project_preview_stop", "project_open_pull_request"] as const

export type ProjectEdit = ReviewIdentity & Readonly<{ path: string; revision: string | null }>
export type ProjectAction = ReviewIdentity & Readonly<{ action: typeof actions[number] }>
export type ProjectReview = ProjectEdit | ProjectAction
export type ProjectComparison = Readonly<{ before: string; after: string }>
export type VerifiedReview = ProjectComparison | Readonly<{ details: string }>

const id = /^[\w-]{1,64}$/
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i
const digest = /^[\da-f]{64}$/

export function projectReviewDescriptor(permissionId: string, name: string, data: Record<string, unknown> | null,
  expectedChat?: unknown): ProjectReview | null | undefined {
  const action = actions.find(item => item === name)
  if (name !== "project_write" && name !== "project_edit" && !action) return undefined
  if (!data || !uuid.test(permissionId)) return null
  const { chatId, projectId, path, revision, output, bytes } = data
  if (typeof chatId !== "string" || !id.test(chatId) || (expectedChat != null && chatId !== expectedChat)
    || typeof projectId !== "string" || !id.test(projectId)
    || typeof output !== "string" || !digest.test(output)
    || typeof bytes !== "number" || !Number.isSafeInteger(bytes) || bytes < 0 || bytes > EDITOR_MAX_BYTES) return null
  const identity = { permissionId, chatId, projectId, output, bytes }
  if (action) return action === data.action && bytes > 0 && bytes <= 128 * 1024 && path === undefined
    ? { ...identity, action } : null
  if (data.action !== undefined || typeof path !== "string" || !isEditorPath(path) ||
    (revision !== null && (typeof revision !== "string" || !digest.test(revision)))) return null
  return { ...identity, path, revision }
}

async function checkText(text: unknown, hash: string | null, length?: number) {
  if (typeof text !== "string" || text.length > EDITOR_MAX_BYTES || text.includes("\0")) return false
  if (hash === null) return text === ""
  const bytes = new TextEncoder().encode(text)
  if (bytes.byteLength > EDITOR_MAX_BYTES || (length != null && length !== bytes.byteLength)
    || new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes) !== text) return false
  const result = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))
  return Array.from(result, n => n.toString(16).padStart(2, "0")).join("") === hash
}

export async function verifyProjectReview(expected: ProjectReview, data: unknown): Promise<VerifiedReview | null> {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null
  const value = data as Record<string, unknown>
  const name = "action" in expected ? expected.action : "project_write"
  if (!projectReviewDescriptor(expected.permissionId, name, expected)
    || Object.entries(expected).some(([field, item]) => value[field] !== item)) return null
  if ("action" in expected) {
    const { details } = value
    if (typeof details !== "string" || /[\u202a-\u202e\u2066-\u2069]/.test(details)
      || !await checkText(details, expected.output, expected.bytes)) return null
    try {
      const args = JSON.parse(details)
      if (!args || typeof args !== "object" || Array.isArray(args) || JSON.stringify(args) !== details) return null
      if (name === "project_exec" && (!Array.isArray(args.cmd) || !args.cmd.length ||
        !args.cmd.every((arg: unknown) => typeof arg === "string" && !!arg && !arg.includes("\0")))) return null
      return { details }
    } catch { return null }
  }
  const { before, after } = value
  if (typeof before !== "string" || typeof after !== "string") return null
  const [input, output] = await Promise.all([
    checkText(before, expected.revision), checkText(after, expected.output, expected.bytes),
  ])
  return input && output ? { before, after } : null
}

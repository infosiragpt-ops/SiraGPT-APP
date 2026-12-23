import { linkedPrompts, turnMetadata as metadata, type TurnRow } from "./chat/linked-prompts"
import { parseMessageFiles } from "./chat/composer-files"
import { documentAttachment, documentEditReference, isNewDocumentCreationRequest, looksLikeExplicitDocumentEdit } from "./document-sandbox-client"
import { resolveDocumentSandboxAdmission } from "./document-sandbox-routing"

export type RevisionDispatch = "keep" | "accepted" | void
type Request = { role?: string; metadata?: unknown; files?: unknown; content?: string }
export type DocumentRevision = { kind: "attached"; attachments: unknown[]; names: string[] }
  | { kind: "create" }
  | { kind: "draft"; reason: "sources" | "selection" | "instruction" | "context" }

const isDocument = (source: unknown) => source === "doc.generate" || source === "document-editor"

export function isDocumentReply(row: Request): boolean {
  return row.role === "ASSISTANT" && isDocument(metadata(row.metadata).source)
}

export function documentPromptLinks(rows: readonly TurnRow[], chatId: string | null): Map<string, string> {
  const pairs = linkedPrompts(rows, chatId, isDocument, true)
  return new Map([...pairs].map(([answer, prompt]) => [answer, prompt.id]))
}

/**
 * A document turn is a receipt for a version. PUT /chats/messages would
 * delete all later answers before we even know whether a new edit is allowed.
 * Only use the original turn's visible attachments, never the live preview.
 */
export function documentRevision(message: Request, prompt: string): DocumentRevision | null {
  if (message.role !== "USER") return null
  const { source, documentInput } = metadata(message.metadata)
  const files = parseMessageFiles(message.files)
  const inputs = files.map(documentAttachment)
  const hasDocument = inputs.some(Boolean)
  if (source === "doc.generate") {
    if (documentInput === "sources" || /^Crear (?:PowerPoint|Word) científico\s*·/i.test(message.content || "")) {
      return { kind: "draft", reason: "sources" }
    }
    if (documentInput === "files" && !hasDocument) return { kind: "draft", reason: "selection" }
    if (documentInput !== undefined && documentInput !== "request" && documentInput !== "files") {
      return { kind: "draft", reason: "context" }
    }
    if (!files.length && isNewDocumentCreationRequest(prompt)) return { kind: "create" }
  }
  if (hasDocument) {
    const { route, attachments } = resolveDocumentSandboxAdmission(prompt, { attachments: files })
    if (route === "edit") {
      const refs = attachments.map(documentEditReference)
      if (files.length !== attachments.length || refs.length > 10 || new Set(refs).size !== refs.length
        || refs.some(id => !id || /^temp(?:[-_]|$)/i.test(id) || !/^(?:[\w-]{1,128}|artifact:[a-f0-9]{6,40})$/.test(id))) {
        return { kind: "draft", reason: "selection" }
      }
      return { kind: "attached", attachments, names: inputs.flatMap(file => file ? [file.name] : []) }
    }
    if (route === "clarify" || looksLikeExplicitDocumentEdit(prompt)) return { kind: "draft", reason: "instruction" }
  }
  if (isDocument(source)) {
    return { kind: "draft", reason: hasDocument ? "instruction" : "selection" }
  }
  return null
}

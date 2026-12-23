"use client"

import { authenticatedFetch, authSessionSignal, captureAuthSession, isAuthSessionCurrent } from "./authenticated-fetch"
import { safeUUID } from "./safe-uuid"
import type { FileUploadResponse } from "./api-types"
import { buildComposerUploadChunks, COMPOSER_UPLOAD_BATCH_LIMITS } from "./composer/upload-batching"
import { shouldUseChunkedUpload } from "./composer/chunked-upload"
import {
  DEFAULT_MAX_DOCUMENTS_PER_FAMILY, DEFAULT_MAX_SIMULTANEOUS_DOCUMENTS, validateDocumentBatch,
} from "../backend/src/config/document-batch-policy"

/**
 * Frontend client for the /api/projects backend.
 *
 * Mirrors the style of lib/gpts-service.ts so the chat-app codebase
 * stays consistent: localStorage JWT, credentials:include, thin
 * wrappers over fetch. When the shared fetch abstraction in
 * lib/api-client.ts matures, this file is a natural candidate to
 * migrate — but for now parity with gpts-service keeps debugging
 * predictable.
 */

export type ProjectType = "general" | "webapp"
export type ProjectHostingProvider = "sira-cloud" | "github"

export interface Project {
  id: string
  userId?: string
  organizationId?: string | null
  name: string
  description: string | null
  instructions: string | null
  type?: ProjectType
  hostingProvider?: ProjectHostingProvider
  isStarred: boolean
  shareId: string | null
  createdAt: string
  updatedAt: string
  deletedAt?: string | null
  deleteAfter?: string | null
  fileCount?: number
  chatCount?: number
}

export interface ProjectMemoryItem {
  id: string
  fact: string
  sourceChatId: string | null
  createdAt: string
}

export interface SharedProjectSnapshot {
  id: string
  name: string
  description: string | null
  createdAt: string
  updatedAt: string
  files: Array<{ id: string; originalName: string; mimeType: string; size: number }>
}

export interface ProjectDetail extends Project {
  files: Array<{
    id: string
    filename: string
    originalName: string
    mimeType: string
    size: number
    createdAt: string
  }>
  chats: Array<{
    id: string
    title: string
    model: string
    createdAt: string
    updatedAt: string
  }>
}

export interface ProjectContextManifest {
  projectId: string | null
  name: string
  isolation: "project_scoped"
  hasInstructions: boolean
  counts: {
    files: number
    chats: number
    memories: number
    documents: number
  }
  fileTypes: Record<string, number>
  textCoverage: {
    extracted: number
    total: number
    percent: number
  }
  updatedAt: string | null
  status: {
    knowledgeReady: boolean
    instructionsReady: boolean
    conversationsReady: boolean
    memoryReady: boolean
  }
}

export interface ProjectChatSummary {
  id: string
  title: string
  model: string
  createdAt: string
  updatedAt: string
  messageCount: number
  snippet: string
  snippetRole: "USER" | "ASSISTANT" | null
}

export interface CreateProjectInput {
  name: string
  organizationId?: string | null
  description?: string
  instructions?: string
  type?: ProjectType
  hostingProvider?: ProjectHostingProvider
}

export interface UpdateProjectInput {
  name?: string
  description?: string | null
  instructions?: string | null
  isStarred?: boolean
}

export type ProjectSort = "activity" | "edited" | "created"

export interface ProjectFilters {
  search?: string
  sort?: ProjectSort
  type?: ProjectType
  trash?: boolean
}

const apiRoot = process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000/api"
const baseUrl = `${apiRoot}/projects`

export function projectsServiceErrorCode(error: unknown): string | null {
  const candidate = error as { code?: unknown; status?: unknown } | null
  if (candidate?.status === 404) return "project_not_found"
  if (typeof candidate?.code === "string" && candidate.code.trim()) return candidate.code.trim()
  return null
}

function authHeaders(): HeadersInit {
  const token = typeof window !== "undefined" ? localStorage.getItem("auth-token") : null
  return {
    "Content-Type": "application/json",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  }
}

async function handle<T>(res: Response): Promise<T> {
  if (!res.ok) {
    let message = `HTTP ${res.status}`
    let code: string | null = null
    try {
      const body = await res.json()
      message = body.error || body.message || message
      const rawCode = typeof body.code === "string" ? body.code : typeof body.error === "string" ? body.error : null
      code = rawCode && /^[a-z0-9_]+$/i.test(rawCode) ? rawCode : null
    } catch {
      // response body wasn't JSON — use the status line
    }
    throw Object.assign(new Error(message), {
      status: res.status,
      code: res.status === 404 ? "project_not_found" : code,
    })
  }
  return res.json() as Promise<T>
}

type ProjectUploadTarget = { owner: string; attachTo: string; signal: AbortSignal }

export class ProjectUploadError extends Error {
  constructor(readonly key: "partialUpload" | "uploadLimit", readonly values: Record<string, number>) {
    super(key)
  }
}

async function projectMultipart(body: FormData, signal: AbortSignal, checkVisit: () => void): Promise<FileUploadResponse> {
  // One visit-local key per sub-batch, even for identical names and bytes.
  // A transport-level replay retains the key. No chat is involved here.
  const headers = { "Idempotency-Key": "project-upload-" + safeUUID() }
  body.append("asyncProcessing", "1")
  body.append("uploadReceipt", "1")
  body.append("sourceChannel", "project")
  const options = { singleDispatch: true, csrfSignal: signal }
  const inspect = async () => {
    checkVisit()
    const res = await authenticatedFetch(`${apiRoot}/files/upload/receipt`, {
      method: "GET", headers, signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
      cache: "no-store", redirect: "error",
    }, options)
    const result = await handle<FileUploadResponse>(res)
    if (result?.receiptStatus !== "ready") throw new Error("upload_unconfirmed")
    return result
  }
  let response: Response
  try {
    response = await authenticatedFetch(`${apiRoot}/files/upload`, {
      method: "POST", body, headers, signal, redirect: "error",
    }, options)
  } catch {
    return inspect()
  }
  if (response.status >= 500 || response.status === 408) return inspect()
  if (!response.ok) return handle<FileUploadResponse>(response)
  let result: FileUploadResponse
  try {
    result = await response.json()
  } catch {
    return inspect()
  }
  // Only a direct response can come from an older server without receipts.
  return result?.receiptStatus === "pending" ? inspect() : result
}

/** Keep the original selection limits before packing transport requests.
 * A target opts into immediate attachment of each confirmed batch. */
async function uploadFiles(files: Iterable<File>, target?: ProjectUploadTarget): Promise<Array<{ id: string }>> {
  const session = authSessionSignal()
  const identity = captureAuthSession()
  const signal = target ? AbortSignal.any([session, target.signal]) : session
  const checkVisit = () => {
    if (signal.aborted || !isAuthSessionCurrent(identity) || (target && (!target.owner || !target.attachTo))) {
      throw new DOMException("Project changed", "AbortError")
    }
  }
  checkVisit()
  const selection = Array.from(files)
  if (!validateDocumentBatch(selection).ok) {
    throw new ProjectUploadError("uploadLimit", {
      total: DEFAULT_MAX_SIMULTANEOUS_DOCUMENTS, family: DEFAULT_MAX_DOCUMENTS_PER_FAMILY,
    })
  }

  const chunks = buildComposerUploadChunks(selection, selection, {
    ...COMPOSER_UPLOAD_BATCH_LIMITS, isolate: shouldUseChunkedUpload,
  })
  const confirmed: Array<{ id: string }> = []
  const seen = new Set<string>()
  const incomplete = () => new ProjectUploadError("partialUpload", { count: confirmed.length, total: selection.length })
  try {
    for (const chunk of chunks) {
      checkVisit()
      let receipt: FileUploadResponse
      if (chunk.isolated) {
        const { apiClient } = await import("./api")
        checkVisit()
        // A local resume record may refer to another account or project.
        receipt = await apiClient.uploadFileChunked(chunk.files[0], { signal, resume: false })
      } else {
        const body = new FormData()
        for (const file of chunk.files) body.append("files", file, file.name)
        if (target) receipt = await projectMultipart(body, signal, checkVisit)
        else {
          const res = await authenticatedFetch(`${apiRoot}/files/upload`, {
            method: "POST", body, signal,
          }, { singleDispatch: true, csrfSignal: signal })
          receipt = await handle<FileUploadResponse>(res)
        }
      }
      checkVisit()
      if (!Array.isArray(receipt?.files) || receipt.files.length !== chunk.files.length || receipt.failed?.length) throw incomplete()
      // HTTP 200 can include failed records, even with IDs. Check the
      // entire acknowledgment before starting any attachment in this batch.
      const accepted: string[] = []
      if (receipt.receiptStatus !== undefined && receipt.receiptStatus !== "ready") throw incomplete()
      for (const [index, row] of receipt.files.entries()) {
        if (!row || (target && row.userId != null && String(row.userId) !== target.owner)) throw incomplete()
        if (receipt.receiptStatus === "ready" && (row.index !== index || row.chatId != null ||
            (row.success === false ? row.id != null : row.success !== true || row.size !== chunk.files[index].size))) {
          throw incomplete()
        }
        if ((row.success != null && row.success !== true) || row.error ||
            row.status === "failed" || row.status === "error" || row.processingStage === "failed") continue
        const id = typeof row.id === "string" ? row.id : Number.isSafeInteger(row.id) && row.id > 0 ? String(row.id) : ""
        if (!id.trim() || id.trim() !== id || seen.has(id)) throw incomplete()
        seen.add(id)
        accepted.push(id)
      }
      for (const id of accepted) {
        checkVisit()
        if (target) await projectsService.attachFile(target.attachTo, id, signal)
        checkVisit()
        confirmed.push({ id })
      }
      if (accepted.length !== chunk.files.length) throw incomplete()
    }
  } catch (error) {
    checkVisit()
    if (error instanceof ProjectUploadError || (!target && !confirmed.length)) throw error
    throw incomplete()
  }
  return confirmed
}

export const projectsService = {
  uploadFiles,

  async list(filters: ProjectFilters = {}): Promise<Project[]> {
    const params = new URLSearchParams()
    if (filters.search) params.set("search", filters.search)
    if (filters.sort) params.set("sort", filters.sort)
    if (filters.type) params.set("type", filters.type)
    if (filters.trash) params.set("trash", "true")
    const qs = params.toString()
    const res = await authenticatedFetch(`${baseUrl}${qs ? `?${qs}` : ""}`, {
      credentials: "include",
      headers: authHeaders(),
    })
    const json = await handle<{ projects: Project[] }>(res)
    return json.projects
  },

  async get(id: string): Promise<ProjectDetail> {
    const res = await authenticatedFetch(`${baseUrl}/${id}`, {
      credentials: "include",
      headers: authHeaders(),
    })
    const json = await handle<{ project: ProjectDetail }>(res)
    return json.project
  },

  async context(id: string): Promise<ProjectContextManifest> {
    const res = await authenticatedFetch(`${baseUrl}/${id}/context`, {
      credentials: "include",
      headers: authHeaders(),
    })
    const json = await handle<{ context: ProjectContextManifest }>(res)
    return json.context
  },

  async listChats(id: string, opts: { search?: string; limit?: number } = {}): Promise<ProjectChatSummary[]> {
    const params = new URLSearchParams()
    if (opts.search) params.set("search", opts.search)
    if (opts.limit) params.set("limit", String(opts.limit))
    const qs = params.toString()
    const res = await authenticatedFetch(`${baseUrl}/${id}/chats${qs ? `?${qs}` : ""}`, {
      credentials: "include",
      headers: authHeaders(),
    })
    const json = await handle<{ chats: ProjectChatSummary[] }>(res)
    return json.chats
  },

  async create(input: CreateProjectInput, signal?: AbortSignal): Promise<Project> {
    const identity = captureAuthSession()
    const lifetime = signal ? AbortSignal.any([authSessionSignal(), signal]) : authSessionSignal()
    const headers = new Headers(authHeaders())
    headers.set("Idempotency-Key", safeUUID())
    const res = await authenticatedFetch(baseUrl, {
      method: "POST",
      credentials: "include",
      headers,
      body: JSON.stringify(input),
      signal: lifetime,
    }, { singleDispatch: true, csrfSignal: lifetime })
    const json = await handle<{ project: Project }>(res)
    if (lifetime.aborted || !isAuthSessionCurrent(identity)) throw new DOMException("Session changed", "AbortError")
    return json.project
  },

  async update(id: string, input: UpdateProjectInput): Promise<Project> {
    const res = await authenticatedFetch(`${baseUrl}/${id}`, {
      method: "PUT",
      credentials: "include",
      headers: authHeaders(),
      body: JSON.stringify(input),
    })
    const json = await handle<{ project: Project }>(res)
    return json.project
  },

  async remove(id: string): Promise<void> {
    const res = await authenticatedFetch(`${baseUrl}/${id}`, {
      method: "DELETE",
      credentials: "include",
      headers: authHeaders(),
    })
    await handle<{ deleted: boolean }>(res)
  },

  async restore(id: string): Promise<Project> {
    const res = await authenticatedFetch(`${baseUrl}/${id}/restore`, {
      method: "POST",
      credentials: "include",
      headers: authHeaders(),
    })
    const json = await handle<{ restored: boolean; project: Project }>(res)
    return json.project
  },

  /** Start a new chat inside this project. Returns the created chat. */
  async startChat(id: string, opts: { title?: string; model?: string } = {}, signal?: AbortSignal) {
    const res = await authenticatedFetch(`${baseUrl}/${id}/chat`, {
      method: "POST",
      credentials: "include",
      headers: authHeaders(),
      body: JSON.stringify(opts),
      signal,
    }, { singleDispatch: true, csrfSignal: signal })
    const json = await handle<{ chat: { id: string; userId: string; title: string; projectId: string | null; model: string } }>(res)
    return json.chat
  },

  async attachFile(projectId: string, fileId: string, signal?: AbortSignal): Promise<void> {
    const res = await authenticatedFetch(`${baseUrl}/${encodeURIComponent(projectId)}/files/${encodeURIComponent(fileId)}`, {
      method: "POST",
      credentials: "include",
      headers: authHeaders(),
      signal,
    }, { singleDispatch: true, csrfSignal: signal })
    if ((await handle<{ attached: boolean }>(res)).attached !== true) throw new Error("attachment_unconfirmed")
  },

  async detachFile(projectId: string, fileId: string): Promise<void> {
    const res = await authenticatedFetch(`${baseUrl}/${projectId}/files/${fileId}`, {
      method: "DELETE",
      credentials: "include",
      headers: authHeaders(),
    })
    await handle<{ detached: boolean }>(res)
  },

  async listMemory(projectId: string): Promise<ProjectMemoryItem[]> {
    const res = await authenticatedFetch(`${baseUrl}/${projectId}/memory`, {
      credentials: "include",
      headers: authHeaders(),
    })
    const json = await handle<{ memories: ProjectMemoryItem[] }>(res)
    return json.memories
  },

  async deleteMemory(projectId: string, factId: string): Promise<void> {
    const res = await authenticatedFetch(`${baseUrl}/${projectId}/memory/${factId}`, {
      method: "DELETE",
      credentials: "include",
      headers: authHeaders(),
    })
    await handle<{ deleted: boolean }>(res)
  },

  async enableShare(projectId: string): Promise<{ shareId: string; url: string }> {
    const res = await authenticatedFetch(`${baseUrl}/${projectId}/share`, {
      method: "POST",
      credentials: "include",
      headers: authHeaders(),
    })
    return handle<{ shareId: string; url: string }>(res)
  },

  async revokeShare(projectId: string): Promise<void> {
    const res = await authenticatedFetch(`${baseUrl}/${projectId}/share`, {
      method: "DELETE",
      credentials: "include",
      headers: authHeaders(),
    })
    await handle<{ revoked: boolean }>(res)
  },

  async getShared(shareId: string): Promise<SharedProjectSnapshot> {
    // Public endpoint — no auth header needed.
    const res = await fetch(`${baseUrl}/share/${shareId}`)
    const json = await handle<{ project: SharedProjectSnapshot }>(res)
    return json.project
  },
}

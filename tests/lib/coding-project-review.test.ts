// @vitest-environment node
import { createHash } from "node:crypto"
import { describe, expect, it, vi } from "vitest"
import { extractChatDecisionRequest } from "@/lib/chat-work-status"
import { invalidateAuthSession } from "@/lib/authenticated-fetch"
import { projectReviewDescriptor, verifyProjectReview, type ProjectAction, type ProjectEdit } from "@/lib/codex/project-review"
import { readProjectReview } from "@/lib/codex/project-review-client"

const before = "\ufeffaño\r\n1\r\n"
const after = "\ufeffaño\r\n2\r\n"
const hash = (text: string) => createHash("sha256").update(text).digest("hex")
const permissionId = "6a854c38-d1b9-4656-9eaf-b0fe6289c360"
const chatId = "chat-1"
const projectId = "project-1"
const descriptor: ProjectEdit = { permissionId, projectId, chatId, path: "src/Día.ts", revision: hash(before),
  output: hash(after), bytes: Buffer.byteLength(after) }
const result = { ...descriptor, before, after }
const card = (attrs: Record<string, unknown> = {}) => extractChatDecisionRequest({
  chatId, agentPermission: { name: "project_write", permissionId, args: JSON.stringify({ ...descriptor, ...attrs }), allowChatScope: true },
})
const response = (body: unknown) => Response.json(body, { headers: { "cache-control": "private, no-store" } })

describe("live Coding permissions", () => {
  it("exposes a single scoped decision, retaining no source text on the card", () => {
    const request = card({ before, after })
    expect(request?.questions[0].options.map(item => item.id)).toEqual(["allow", "deny"])
    expect(request?.projectReview).toEqual(descriptor)
    expect(projectReviewDescriptor(permissionId, "project_edit", descriptor, chatId)).toEqual(descriptor)
    expect(JSON.stringify(request)).not.toContain("año")
  })
  it.each([{ chatId: "other" }, { projectId: "bad!" }, { revision: "" }, { output: "bad" }, { bytes: -1 },
    { bytes: 512001 }, { path: "dir/../file" }, { path: "dir/.env" }, { action: "project_exec" },
    { path: "/tmp" }, { path: "X:\\app" }, { path: "a\u202eb" }])("fails closed on %j", attrs => {
    expect(card(attrs)?.questions[0].options.map(item => item.id)).toEqual(["deny"])
    expect(card(attrs)?.projectReview).toBeUndefined()
  })
  it("verifies the exact UTF-8 files including BOM, LF and CRLF", async () => {
    expect(await verifyProjectReview(descriptor, result)).toEqual({ before, after })
    for (const update of [{ chatId: "other" }, { projectId: "else" }, { permissionId: "other" }, { path: "app.js" },
      { before: before.slice(1) }, { after: after.replace(/\r/g, "") }, { after: before }, { after: after + "\0" }]) {
      expect(await verifyProjectReview(descriptor, { ...result, ...update })).toBeNull()
    }
    const missing = { ...descriptor, revision: null }
    expect(await verifyProjectReview(missing, { ...result, revision: null })).toBeNull()
    expect(await verifyProjectReview(missing, { ...missing, before: "", after })).toEqual({ before: "", after })
    const empty = { ...descriptor, bytes: 0, output: hash("") }
    expect(await verifyProjectReview(empty, { ...empty, before, after: "" })).toEqual({ before, after: "" })
    const broken = { ...descriptor, output: hash("\ud800"), bytes: 3 }
    expect(await verifyProjectReview(broken, { ...broken, before, after: "\ud800" })).toBeNull()
  })
  it("validates the command, its action, exact arguments and review scope", async () => {
    const details = JSON.stringify({ cmd: ["node", "--test", "café.test.js"] })
    const action: ProjectAction = { permissionId, projectId, chatId, action: "project_exec", output: hash(details), bytes: Buffer.byteLength(details) }
    expect(projectReviewDescriptor(permissionId, "project_preview_start", action, chatId)).toBeNull()
    expect(projectReviewDescriptor(permissionId, "project_exec", action, chatId)).toEqual(action)
    expect(await verifyProjectReview(action, { ...action, details })).toEqual({ details })
    expect(await verifyProjectReview(action, { ...action, details: details.replace("node", "test") })).toBeNull()
    const invalid = { ...action, bytes: 2, output: hash("{}") }
    expect(await verifyProjectReview(invalid, { ...invalid, details: "{}" })).toBeNull()
  })

  it("uses only the permission and chat IDs in the URL and never requests a replay", async () => {
    const request = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => response(result))
    const signal = new AbortController().signal
    expect(await readProjectReview(descriptor, signal, request)).toEqual({ before, after })
    expect(request).toHaveBeenCalledTimes(1)
    const [url, options] = request.mock.calls[0]
    expect(String(url)).toMatch(new RegExp("/api/agent/permission/" + permissionId + "/project-review\\?chatId=chat-1$"))
    expect(options).toEqual({ method: "GET", credentials: "include", redirect: "error", cache: "no-store", signal })
  })
  it("refuses redirects, oversized responses and session changes after the request", async () => {
    const signal = new AbortController().signal
    for (const body of [Response.redirect("https://example.invalid"), response({ ...result, before: "unverified" }),
      new Response("{}", { headers: { "content-length": "7000000", "content-type": "application/json" } }),
      response({ ...result, other: "0".repeat(6200000) })]) {
      await expect(readProjectReview(descriptor, signal, async () => body)).rejects.toThrow()
    }
    await expect(readProjectReview(descriptor, signal, async () => {
      invalidateAuthSession()
      return response(result)
    })).rejects.toThrow("unverified_review")
    await expect(readProjectReview(descriptor, AbortSignal.abort(), async () => response(result))).rejects.toThrow()
  })
})

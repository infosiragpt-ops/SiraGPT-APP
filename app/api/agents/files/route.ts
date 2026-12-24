import { boundedWorkspaceRequest, workspaceIndex } from "@/server/agents/workspace-request"
import { createHash } from "node:crypto"
import JSZip from "jszip"
import type { NextRequest } from "next/server"
import { validateActiveSession } from "@/lib/auth"
import { existingWorkspace, inspectWorkspace } from "@/server/agents/tools"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const privateHeaders = {
  "Cache-Control": "private, no-store, no-transform",
  "X-Content-Type-Options": "nosniff",
}

function failure(error: string, status: number) {
  return Response.json({ error }, { status, headers: privateHeaders })
}

export async function POST(request: NextRequest) {
  const bearer = /^Bearer\s+(.+)$/i.exec(request.headers.get("authorization") || "")?.[1]?.trim()
  const token = bearer || request.cookies?.get("auth-token")?.value?.trim()
  if (!token) return failure("session_required", 401)
  if (!bearer && request.headers.get("origin") !== new URL(request.url).origin) return failure("origin_required", 403)
  const user = await validateActiveSession(token, request)
  if (!user) return failure("session_required", 401)
  const parsed = await boundedWorkspaceRequest(request, 4096)
  if (!parsed.ok) return failure(parsed.error, parsed.status)
  const { body } = parsed
  const listing = body.action === "list"
  const fields = listing ? ["session_id", "action"] : ["session_id", "revision"]
  if (typeof body.session_id !== "string" || Object.keys(body).some(key => !fields.includes(key))
    || (!listing && (typeof body.revision !== "string" || !/^[a-f0-9]{64}$/.test(body.revision)))) {
    return failure("invalid_request", 400)
  }
  const workspace = existingWorkspace(body.session_id, user.id)
  if (!workspace) return failure("workspace_missing", 404)
  try {
    if (listing) return Response.json(workspaceIndex(workspace), { headers: privateHeaders })
    const { entries, revision } = inspectWorkspace(workspace)
    if (revision !== body.revision) return failure("workspace_changed", 409)
    if (!entries.size) return failure("empty_workspace", 404)
    const zip = new JSZip()
    for (const [name, bytes] of entries) zip.file(name, bytes, { createFolders: false })
    const data = await zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE", compressionOptions: { level: 5 } })
    return new Response(data, {
      headers: {
        ...privateHeaders,
        "Content-Type": "application/zip",
        "Content-Length": String(data.byteLength),
        "Content-Digest": "sha-256=:" + createHash("sha256").update(new Uint8Array(data)).digest("base64") + ":",
        "X-Sira-Project-Revision": revision,
        "Content-Disposition": 'attachment; filename="sira-proyecto-' + revision.slice(0, 10) + '.zip"',
      },
    })
  } catch {
    return failure("workspace_unavailable", 409)
  }
}

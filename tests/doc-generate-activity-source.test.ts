import assert from "node:assert/strict"
import { test } from "node:test"
import fs from "node:fs"
import path from "node:path"

// Edición milimétrica — one timeline per turn: document creation
// (/api/doc/generate) streams the AgentRunner's stage v2 rows; the chat keeps
// them on the placeholder (ActivityRail while it works) and on the delivered
// message (finished timeline), in the normal send and in the edit-and-resend path.
const source = fs.readFileSync(path.join(process.cwd(), "lib", "chat-context-integrated.tsx"), "utf8")

test("doc generation keeps the runner rows on the placeholder and the delivered message", () => {
  const start = source.indexOf("} else if (intent === 'doc' || intent === 'ppt') {")
  const end = source.indexOf("waitsForDefaultStreamTerminal = true", start)
  assert.ok(start >= 0 && end > start)
  const branch = source.slice(start, end)
  assert.match(branch, /let docActivity: ActivityStep\[\] = \[\]/)
  assert.match(branch, /progressPct: lastPct, activityLog: docActivity/)
  assert.match(branch, /if \(ev\.tool \|\| ev\.callId\) docActivity = appendActivity\(docActivity, ev\)/)
  assert.match(branch, /activityLog: finalizeActivity\(docActivity\)/)
  // The cancellation fence stays right before the billable call.
  assert.match(branch, /throwIfTurnCancelled\(\);[\s\S]{0,500}apiClient\.generateDocStream\(/)
})

test("edit-and-resend keeps the canonical live timeline without replacing the old message", () => {
  const read = (path: string) => fs.readFileSync(path, "utf8")
  const router = read("components/chat-interface-enhanced.tsx")
  const editor = read("lib/use-document-editor-chat.ts")
  const start = source.indexOf("const editAndRegenerate = useCallback(")
  const end = source.indexOf("const pollVideoStatus", start)
  assert.ok(start >= 0 && end > start)
  const edit = source.slice(start, end)
  const fence = edit.indexOf("documentRevision(originalMessage, newContent)")
  assert.ok(fence > 0 && fence < edit.indexOf("clearTurnsForMessages(") && fence < edit.indexOf("apiClient.editUserMessage("))
  assert.doesNotMatch(edit, /generateDocStream/)
  assert.match(router, /startDocumentSandbox\(prompt, revision\.attachments, key, undefined, undefined, "attached"\)/)
  assert.match(router, /addMessage\(prompt, \[\], chat, false, "doc", \{[\s\S]{0,150}documentRevision: true/)
  assert.match(editor, /activity = appendActivity\(activity, event\)/)
  assert.match(editor, /activityLog: activity/)
  assert.match(editor, /finalizeActivity\(activity\)/)
  assert.match(editor, /apiClient\.editDocumentStream\(/)
  assert.match(editor, /apiClient\.followDocumentEdit\(/)
})

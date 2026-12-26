import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { leavesOnItsOwn } from "../lib/chat/cloud-queue"
import { createPersistedComposerQueueItem } from "../lib/chat/composer-queue"

// Auxiliary source-boundary checks only; not SPEC §10.2 acceptance or UI E2E.
const source = readFileSync(join(process.cwd(), "components/chat-interface-enhanced.tsx"), "utf8")
test("document editor admission intercepts before Word/Excel connectors and never falls back", () => {
  const early = source.indexOf("const sandboxDecision = researchCommand || summarizing || codingWorkspace || isWordConnectorActive || isExcelConnectorActive")
  const word = source.indexOf("if (isWordConnectorActive)", early)
  const excel = source.indexOf("if (isExcelConnectorActive)", early)
  const later = source.indexOf("const documentSandboxRoute = researchCommand || summarizing || codingWorkspace ? null : resolveDocumentSandboxAdmission(msg, { attachments: filesToSend }).route")
  const legacy = source.indexOf("const shouldStartAgenticLoopImmediately =", later)
  assert.ok(early > 0 && word > early && excel > word)
  const admission = source.slice(early, word)
  // A verified coding turn stays in its project. Open document connectors
  // keep editing their own document; other document turns are admitted by id.
  assert.match(admission, /const sandboxDecision = researchCommand \|\| summarizing \|\| codingWorkspace \|\| isWordConnectorActive \|\| isExcelConnectorActive/)
  assert.match(admission, /\? \{ route: null, attachments: \[\] \}\s*: resolveDocumentSandboxAdmission\(msg, \{/)
  assert.doesNotMatch(admission, /need_original|wordHtml|connectorOpen/)
  assert.match(admission, /const targetAttachments = queuedDocTarget\s*\?\s*queuedDocTarget\.fileIds\.map\(\(id\) => \(\{ id \}\)\)\s*:\s*sandboxDecision\.attachments;/)
  assert.match(admission, /await startDocumentSandbox\(msg, targetAttachments, idempotencyKey, documentPreflight.signal, \(chatId\) =>/)
  assert.match(admission, /return; \/\/ No silent fallback/)
  assert.ok(later > excel && legacy > later)
  const composer = source.slice(later, legacy)
  assert.match(composer, /const documentSandboxRoute = researchCommand \|\| summarizing \|\| codingWorkspace \? null : resolveDocumentSandboxAdmission\(msg, \{ attachments: filesToSend \}\)\.route/)
  assert.match(composer, /documentSandboxRoute === "clarify".*E_EDIT_AMBIGUOUS/)
  assert.match(composer, /await startDocumentSandbox\(msg, filesToSend, idempotencyKey, documentPreflight.signal, \(chatId\) =>/)
  assert.match(composer, /return; \/\/ No silent fallback/)
  assert.match(source, /!hasMediaGenerator && \(documentSandboxRoute === "edit" \|\| documentSandboxRoute === "clarify"\)/)
})
test("the document editor runs on the model and provider picked in the composer", () => {
  assert.match(source, /import \{ useDocumentEditorChat \} from "@\/lib\/use-document-editor-chat"/)
  assert.match(source, /useDocumentEditorChat\(\{\s*externalRecovery: true,\s*currentChat, userId: user\?\.id \|\| null, selectedModel, selectProvider, setCurrentChat, selectChat,/)
  const hook = readFileSync(join(process.cwd(), "lib/use-document-editor-chat.ts"), "utf8")
  assert.match(hook, /model: context\.selectedModel,\s*provider: context\.selectProvider/)
  assert.match(hook, /apiClient\.stopAIStream\(run\.streamId, run\.chatId, (["'])document\1\)/)
})
test("background queue cannot bypass verified admission through the generic chat API", () => {
  const start = source.indexOf("const bgIndex = pendingMsgQueueRef.current.findIndex")
  const end = source.indexOf("if (bgIndex < 0) return", start)
  assert.ok(start > 0 && end > start)
  assert.match(source.slice(start, end), /return leavesOnItsOwn\(item\);/)
  assert.equal(leavesOnItsOwn(createPersistedComposerQueueItem({
    id: "queued-1", ownerId: "person", chatId: "chat", msg: "Corrige el título de este documento", idempotencyKey: "turn-1",
    files: [{ id: "file-1", name: "tesis.docx", type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }],
  })), false)
})
test("Stop delegates to durable document cancellation before touching a local transport", () => {
  const start = source.indexOf("const stopActiveGeneration =")
  const end = source.indexOf("const scopedController", start)
  assert.match(source.slice(start, end), /if \(stopDocumentSandbox\(targetChatId\)\) return/)
})
test("an explicit edit is asked in the chat, never to who makes a new document", () => {
  const context = readFileSync(join(process.cwd(), "lib/chat-context-integrated.tsx"), "utf8")
  assert.match(context, /if \(\(intent === 'doc' \|\| intent === 'ppt'\) && \(options\?\.researchArtifact \|\| !looksLikeExplicitDocumentEdit\(content\)\)\) \{\s+\/\/ Document generation — Word/)
  assert.equal(context.match(/apiClient\.generateDocStream\(/g)?.length, 1)
  // It used to be answered with a fixed sentence, although the chat had the file.
  assert.doesNotMatch(context, /Adjunta o exporta el documento original/)
})

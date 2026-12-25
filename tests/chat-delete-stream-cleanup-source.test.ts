import assert from "node:assert/strict"
import { describe, it } from "node:test"
import fs from "node:fs"
import path from "node:path"

const providerPath = path.join(process.cwd(), "lib", "chat-context-integrated.tsx")
const source = fs.readFileSync(providerPath, "utf8")

function sliceBetween(startMarker: string, endMarker: string): string {
  const start = source.indexOf(startMarker)
  assert.notEqual(start, -1, `missing start marker: ${startMarker}`)
  const end = source.indexOf(endMarker, start)
  assert.notEqual(end, -1, `missing end marker after ${startMarker}: ${endMarker}`)
  return source.slice(start, end)
}

describe("chat deletion streaming cleanup source contract", () => {
  it("has a chat-scoped stream discard helper that aborts local/backend generation and clears placeholders", () => {
    assert.doesNotMatch(source, /currentStreamIdRef|abortControllerRef/, "no shared last-stream fallback")
    const trackedShape = source.match(/const streamControllersRef = useRef\(new Map<string, \{([^{}]+)\}>/)?.[1]
    assert.deepEqual(trackedShape?.split(";").map(field => field.trim()), [
      "streamId: string", "controller: AbortController", "idempotencyKey?: string", "projectPermission?: LiveProjectPermission",
    ])
    assert.match(source, /markChatStreaming\(activeChat\.id, streamId, controller, turnIdempotencyKey\)/)
    assert.match(source, /tracked\?\.controller !== controller \|\| tracked\.streamId !== streamId/)

    const cleanup = sliceBetween(
      "const discardActiveStreamForChat = useCallback(",
      "// Stable, identity-preserving snapshot getter",
    )

    assert.match(cleanup, /streamControllersRef\.current\.get\(chatId\)/, "cleanup must find chat-scoped controllers")
    assert.match(cleanup, /tracked\?\.controller\.abort\(\)/, "cleanup must abort foreground/background fetches")
    assert.match(cleanup, /const streamIdToStop = tracked\?\.streamId\s*\n\s*try/, "no fallback to another chat's id")
    assert.match(cleanup, /streamControllersRef\.current\.delete\(chatId\)/, "cleanup must remove the deleted chat from active streaming ids")
    assert.match(cleanup, /streamBuffersRef\.current\.get\(chatId\)/, "cleanup must dispose queued rAF token flushes so no empty assistant placeholder leaks")
    assert.match(
      cleanup,
      /const owner = currentUserIdRef\.current\s+if \(owner\) clearPending\(chatId,\s*owner\)/,
      "cleanup must prevent pending-message retry from resurrecting the deleted chat for the current owner",
    )
    assert.doesNotMatch(cleanup, /clearPending\(chatId\)/, "cleanup must never discard another account's pending messages")
    assert.match(cleanup, /bg\.cancel\(chatId\)/, "cleanup must remove the deleted chat from background stream UI")
    assert.match(
      cleanup,
      /apiClient\.stopAIStream\(streamIdToStop,\s*chatId, "chat", tracked\?\.idempotencyKey\)/,
      "cleanup must notify the backend with both stream and chat ids so the persisted Cowork run is cancelled",
    )
    assert.match(cleanup, /inCloud \? apiClient\.stopDocument\(streamIdToStop, chatId\)/, "a new document goes on without its page")
  })

  it("deleteChat invokes cleanup before deletion and clears stale current-chat selection", () => {
    const deleteBlock = sliceBetween(
      "const deleteChat = useCallback(",
      "\n\n  const regenerateMessage",
    )

    assert.match(
      deleteBlock,
      /discardActiveStreamForChat\(chatId,\s*\{\s*notifyBackend:\s*true\s*\}\)[\s\S]*await apiClient\.deleteChat\(chatId\)/,
      "deleteChat must cancel an in-flight generation for the chat being deleted before awaiting the DELETE request",
    )
    assert.match(
      deleteBlock,
      /setCurrentChat\(prev => \(prev\?\.id === chatId \? null : prev\)\)/,
      "deleteChat must clear the current chat with a functional update so stale closures cannot leave the deleted chat selected",
    )
    assert.match(
      deleteBlock,
      /localStorage\.removeItem\('currentChatId'\)/,
      "deleteChat must remove the persisted currentChatId when the selected chat is deleted",
    )
  })
})

import assert from "node:assert/strict"
import { describe, it } from "node:test"
import fs from "node:fs"
import path from "node:path"

const source = fs.readFileSync(
  path.join(process.cwd(), "lib", "chat-context-integrated.tsx"),
  "utf8",
)

function sliceBetween(startMarker: string, endMarker: string, from = 0): string {
  const start = source.indexOf(startMarker, from)
  assert.notEqual(start, -1, `missing start marker: ${startMarker}`)
  const end = source.indexOf(endMarker, start)
  assert.notEqual(end, -1, `missing end marker after ${startMarker}: ${endMarker}`)
  return source.slice(start, end)
}

describe("chat turn terminal contract", () => {
  it("never shows the English monthly-limit copy nor treats a bare 429 as quota", () => {
    assert.doesNotMatch(source, /Monthly API limit exceeded/)
    assert.doesNotMatch(source, /Please upgrade/)
    assert.doesNotMatch(source, /status === 429/)
  })

  it("reaches triggerUpgradeModal only for kind === 'quota'", () => {
    assert.match(
      source,
      /const isPlanQuotaFailure = \(error: unknown\): boolean => describeGenerateFailure\(error\)\.kind === 'quota';/,
    )
    const calls = [...source.matchAll(/triggerUpgradeModal\(errorMessage, errorData\)/g)]
    assert.equal(calls.length, 4, "the four generate error sites")
    for (const call of calls) {
      const before = source.slice(Math.max(0, (call.index ?? 0) - 500), call.index)
      assert.match(
        before,
        /if \((?:failure\.kind === 'quota'|isPlanQuotaFailure\(error\))\) \{/,
        "the upgrade prompt must sit under a quota-only condition",
      )
    }
  })

  it("settles the placeholder on close, error and catch so Pensando cannot stick", () => {
    const terminal = sliceBetween("function finalizeAssistantPlaceholder(", "function getRegenerationAttempt(")
    assert.match(terminal, /opts: \{ error\?: string \| null; markEmpty\?: boolean; contextRetry\?: ContextRetry; turnReview\?: TurnReview \} = \{\}/)
    assert.match(terminal, /settledTrace\(settleActivity\(msg\), opts\.error \? "transport_closed" : "cancelled"\)/)
    assert.match(terminal, /contextRetry: opts\.contextRetry, turnReview: opts\.turnReview/)
    assert.match(terminal, /reasoningStreaming: false, progressStage: undefined/)
    assert.match(terminal, /error: GENERATE_ERROR_COPY\.empty/)

    const onClose = sliceBetween("async function onChatReplyClose()", "function onChatReplyError(error)")
    assert.match(onClose, /finishReasoning\(\)/)
    assert.match(onClose, /if \(!finalPartial && !recoveredOnClose && !isUserStopped\(\)\) \{\s*finalizePlaceholder\(\{ markEmpty: true \}\)/)

    const onError = sliceBetween("function onChatReplyError(error)", "            controller.signal,")
    assert.match(onError, /finishReasoning\(\)/)
    assert.match(onError, /finalizePlaceholder\(\{\s*error: \(fromComposerQueue \|\| turnAccepted\) && failure\.kind === 'transport' \? GENERATE_ERROR_COPY\.unconfirmed\s*: chatErrorText\(error/)
    assert.match(onError, /contextRetry: !fromComposerQueue && !turnAccepted && failure\.kind === 'context' \? retryForContext\(\) : undefined/)
    assert.match(onError, /if \(!userStopped && !turnAccepted\) \{\s*if \(!fromComposerQueue && failure\.retryable/)
    const review = sliceBetween("const reviewFailure =", "const retryForContext =")
    assert.match(review, /reviewForFailure\(kind, error, receipt\)\s*if \(review \|\| \(!fromComposerQueue && !turnAccepted\)\) return review/)
    assert.match(review, /reviewForFailure\('unconfirmed', error, receipt\)\s*: \{ mode: 'blocked' \}/)
    assert.match(onError, /turnReview: reviewFailure\(failure\.kind, error\)/)
    const settledQuota = /finalizeAssistantPlaceholder\(msg, \{ error: quotaMessage, turnReview: reviewFailure\(failure\.kind, error\) \}\)/
    assert.match(onError, settledQuota)

    const catchBlock = sliceBetween("} catch (error: any) {\n        streamFailed = true;", "      } finally {")
    assert.match(catchBlock, /finalizeAssistantPlaceholder\(msg, \{ error: failureText, contextRetry: retry, turnReview: review \}\)/)
    assert.match(catchBlock, settledQuota)

    const finalizePlaceholder = sliceBetween("const finalizePlaceholder = (opts", "// STEP 3: Nayi streaming API call karein")
    assert.match(finalizePlaceholder, /finalizeAssistantPlaceholder\(msg, opts\)/)
  })

  it("gives the reasoning handlers a finish() that cancels the late flush", () => {
    const handlers = sliceBetween("function createReasoningHandlers(opts: {", "function createActivityHandlers(opts: {")
    assert.match(handlers, /finish: \(\) => \{/)
    assert.match(handlers, /if \(flushTimer\) \{ clearTimeout\(flushTimer\); flushTimer = null \}/)
    assert.match(handlers, /if \(isCancelled\(\) \|\| finished\) return/)
  })

  it("marks non-retryable failures terminal and keeps retryable ones automatic with a floor", () => {
    const onError = sliceBetween("function onChatReplyError(error)", "            controller.signal,")
    assert.match(onError, /if \(!fromComposerQueue && failure\.retryable && !\(error as any\)\?\.contentDelivered\) \{\s*scheduleTurnRetry\(activeChat\.id, turnIdempotencyKey, pendingVersion, \{\s*retryAfterMs: failure\.retryAfterMs,\s*minDelayMs: PENDING_REPLAY_MIN_DELAY_MS/)
    assert.match(onError, /\} else \{\s*markTurnTerminal\(activeChat\.id, turnIdempotencyKey, pendingVersion, failure\.kind\)/)
  })

  it("leases the turn before the generate call and releases it in finally", () => {
    const addMessage = sliceBetween("const addMessage = useCallback(", "  const retryPendingMessage = useCallback")
    assert.match(addMessage, /const pendingVersion = \{\s*ownerId: pendingOwnerId,\s*expected: pendingMessage \?\? getPendingTurn\(activeChat\.id, turnIdempotencyKey, pendingOwnerId\)/)
    assert.match(addMessage, /if \(retryablePending\) pendingVersion\.expected = retryablePending/)
    const leaseIndex = addMessage.indexOf("markTurnInFlight(activeChat.id, turnIdempotencyKey, pendingVersion)")
    const prepareIndex = addMessage.indexOf("prepareTurnDispatch(")
    const generateIndex = addMessage.indexOf("await apiClient.generateAIStream(")
    assert.ok(prepareIndex >= 0 && leaseIndex > prepareIndex, "persist the pause before leasing")
    assert.doesNotMatch(addMessage, /enableAutomaticRetry\(/, "no fresh POST by default on reload")
    assert.ok(generateIndex > leaseIndex, "lease before the generate call")
    assert.match(addMessage, /refreshTurnLease\(activeChat\.id, turnIdempotencyKey, pendingVersion\);\s*\}, TURN_LEASE_REFRESH_MS\)/)
    // Hidden tabs throttle timers: stream activity refreshes the lease too.
    assert.match(addMessage, /\(chunk\) => \{\s*touchTurnLease\(\);/)
    assert.match(addMessage, /onActivity: \(text: string, event\?: ActivityEvent\) => \{\s*touchTurnLease\(\);/)

    const finallyBlock = sliceBetween("      } finally {\n        if (turnLeaseTimer)", "      return terminalSucceeded;")
    assert.match(finallyBlock, /clearInterval\(turnLeaseTimer\)/)
    assert.match(finallyBlock, /releaseTurnLease\(activeChat\.id, turnIdempotencyKey, pendingVersion\)/)
  })

  it("defers a pending replay leased by another tab or already in flight here", () => {
    const retry = sliceBetween(
      "const retryPendingMessage = useCallback(async (msg: PendingMessage): Promise<PendingRetryResult> => {",
      "  useEffect(() => {",
    )
    const leaseIndex = retry.indexOf("isTurnLeasedByAnotherTab(msg.chatId, pendingTurnKey, msg.ownerId)")
    const flightIndex = retry.indexOf("apiClient.isGenerateTurnInFlight(pendingTurnKey, msg.chatId)")
    const addIndex = retry.indexOf("await addMessage(")
    assert.ok(leaseIndex >= 0 && flightIndex >= 0 && addIndex >= 0)
    assert.ok(leaseIndex < addIndex && flightIndex < addIndex, "both checks run before addMessage")
    assert.match(retry.slice(leaseIndex, leaseIndex + 120), /\) return 'defer'/)
    assert.match(retry.slice(flightIndex, flightIndex + 80), /\) return 'defer'/)
  })

  it("gives each failed turn ONE retry path (no second answer to the same prompt)", () => {
    // A new send supersedes the chat's older drafts (never answered after it).
    const addMessage = sliceBetween("const addMessage = useCallback(", "  const retryPendingMessage = useCallback")
    assert.match(addMessage, /if \(!options\?\.reusePending && !follow\) \{\s*supersedeOtherTurns\(activeChat\.id, turnIdempotencyKey, pendingOwnerId\);/)

    // «Reintentar» (regenerate) and edit drop the drafts of the turns they replace.
    const regenerate = sliceBetween("const regenerateMessageImpl = async", "// STEP 1: Delete messages from backend first")
    assert.match(regenerate, /clearTurnsForMessages\(\s*currentChat\.id,\s*\[originalUserMessage, \.\.\.messagesToDelete\],/)
    const edit = sliceBetween("const editAndRegenerate = useCallback(", "const updatedUserMessage = {")
    assert.match(edit, /clearTurnsForMessages\(\s*currentChat\.id,\s*currentChat\.messages\.slice\(messageIndex\),/)

    // A replay is skipped once the turn was answered elsewhere or superseded,
    // and re-checked after the await (a «Reintentar» may have raced it).
    const retry = sliceBetween(
      "const retryPendingMessage = useCallback(async (msg: PendingMessage): Promise<PendingRetryResult> => {",
      "  useEffect(() => {",
    )
    assert.match(retry, /const replayState = pendingTurnReplayState\(messages, msg\)/)
    assert.match(retry, /if \(replayState === 'answered' && confirmedTurnPair\(targetChat, receipt\)\) \{\s*return 'success'/)
    assert.equal(retry.match(/return 'success'/g)?.length, 1)
    assert.match(retry, /const version = \{ ownerId: msg\.ownerId, expected: msg \}/)
    assert.match(retry, /hasLegacyRegeneration\(targetChat, receipt, pendingTurn\.userIndex\)\) \{\s*clearPendingTurn\(msg\.chatId, pendingTurnKey, version\)\s*return 'defer'/)
    assert.match(retry, /await apiClient\.getChat\(msg\.chatId, \{ signal, cache: 'no-store', readOnly: true \}\)/)
    assert.match(addMessage, /onTurnAccepted: rememberAcceptance/)
    assert.match(addMessage, /markTurnTerminal\(activeChat\.id, turnIdempotencyKey, pendingVersion, 'turn_accepted'\)/)
    assert.match(retry, /if \(replayState === 'superseded'\) \{\s*markTurnTerminal\(msg\.chatId, pendingTurnKey, version, 'superseded'\)\s*return 'defer'/)
    const recheck = retry.indexOf("const storedTurn = getPendingTurn(msg.chatId, pendingTurnKey, msg.ownerId)")
    const add = retry.indexOf("await addMessage(")
    assert.ok(recheck > 0 && recheck < add, "stored draft re-checked right before the replay")
  })

  it("shows the client's classified copy verbatim instead of re-normalizing it", () => {
    assert.match(source, /if \(error && typeof error\.kind === 'string' && typeof error\.message === 'string' && error\.message\.trim\(\)\) \{\s*return error\.message\.trim\(\);/)
  })
})

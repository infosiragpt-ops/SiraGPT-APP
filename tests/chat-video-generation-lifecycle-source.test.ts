import assert from "node:assert/strict"
import { describe, it } from "node:test"
import fs from "node:fs"
import path from "node:path"

const root = process.cwd()
const chatContext = fs.readFileSync(path.join(root, "lib", "chat-context-integrated.tsx"), "utf8")
const chatComponent = fs.readFileSync(path.join(root, "components", "chat-interface-enhanced.tsx"), "utf8")
const apiClient = fs.readFileSync(path.join(root, "lib", "api.ts"), "utf8")
const aiRoute = fs.readFileSync(path.join(root, "backend", "src", "routes", "ai.js"), "utf8")
const videoRoute = fs.readFileSync(path.join(root, "backend", "src", "routes", "video.js"), "utf8")

describe("chat video generation lifecycle source contract", () => {
  it("keeps the composer busy until video polling reaches a terminal state", () => {
    assert.match(
      chatContext,
      /onOperationStarted\?: \(operationId: string\) => void/,
      "video options must expose operation-start lifecycle callback"
    )
    assert.match(
      chatContext,
      /onGenerationSettled\?: \(status: VideoGenerationTerminalStatus, payload\?: any\) => void/,
      "video options must expose terminal lifecycle callback"
    )
    assert.match(
      chatContext,
      /pollVideoStatus\(videoResponse\.operationId, activeChat\.id,[\s\S]{0,180}onSettled: options\?\.onGenerationSettled/,
      "addVideoMessage must wire polling completion back to the composer"
    )
    assert.match(
      chatComponent,
      /if \(!pollingStarted\) \{[\s\S]{0,80}settleLocalVideoState\(\);[\s\S]{0,40}\}/,
      "handleVideoGeneration must not clear local video state immediately after kickoff"
    )
  })

  it("lets the stop button cancel the active video operation", () => {
    assert.match(
      apiClient,
      /async cancelVideoGeneration\(operationId: string, chatId\?: string\)/,
      "api client must expose video operation cancellation"
    )
    assert.match(
      chatComponent,
      /currentVideoOperationIdRef\.current[\s\S]{0,220}apiClient\.cancelVideoGeneration\(videoOperationId, targetChatId \|\| undefined\)/,
      "stopActiveGeneration must cancel the current video operation id"
    )
    assert.match(
      chatContext,
      /options\?\.signal\?\.addEventListener\('abort', onAbort, \{ once: true \}\)/,
      "video polling must stop when the composer AbortController is aborted"
    )
  })

  it("does not leave failed or cancelled videos stuck in processing", () => {
    assert.match(
      aiRoute,
      /router\.post\('\/video-cancel\/:operationId'/,
      "AI route must proxy cancellation for frontend callers"
    )
    assert.match(
      videoRoute,
      /router\.post\('\/cancel\/:operationId'/,
      "video route must mark active operations cancelled"
    )
    // The server writes how a video ends (backend/tests/video-ends-in-chat.test.js):
    // no page decides that it took too long, nor stops it for that.
    const polling = chatContext.slice(chatContext.indexOf("const pollVideoStatus = useCallback"), chatContext.indexOf("const addVideoMessage = useCallback"))
    assert.ok(polling.length > 0, "video polling implementation must exist")
    assert.doesNotMatch(polling, /cancelVideoGeneration|Date\.now/)
  })

  it("passes uploaded image files and direct /api/files/:id results into video generation", () => {
    assert.match(
      chatContext,
      /sourceImageFiles\?: any\[\]/,
      "video options should accept original uploaded image objects before the composer clears them"
    )
    assert.match(
      chatContext,
      /sourceImageFiles: options\?\.sourceImageFiles/,
      "addVideoMessage should read image URLs from the captured source files"
    )
    assert.match(
      chatContext,
      /resolveVideoReferenceUrls\([\s\S]{0,250}getFile: \(id\) => apiClient\.getFile\(id\)/,
      "addVideoMessage must use the tested file resolver for selected references"
    )
    assert.match(
      chatContext,
      /image_urls: imageUrls/,
      "all resolved image references should be submitted to fal.ai for reference-to-video"
    )
  })
})

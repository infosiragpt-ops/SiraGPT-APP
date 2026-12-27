import assert from "node:assert/strict"
import path from "node:path"
import { after, before, describe, it } from "node:test"

import { aiService, shouldRouteTextPromptThroughAgenticRuntime } from "../lib/ai-service"
import { pieceFor } from "../lib/chat/cloud-pieces"
import { readPictureTurn } from "../lib/chat/picture-intent"
import { detectCodingIntent } from "../lib/software-build-intent"

const backend = (file: string) => require(path.join(process.cwd(), "backend", file))
const { buildSemanticIntentAnalysis } = backend("src/services/agents/semantic-intent-router.js")
const { messages } = backend("tests/fixtures/messages-by-destination.json") as { messages: Array<{ asks: string; also?: string[]; text: string }> }

/** Where a message really ends, with the same steps as the composer. */
const RIGHT: Record<string, string[]> = {
  answer: ["chat", "math"],
  search: ["chat"],
  picture: ["picture", "video", "chat"],
  visual: ["chat", "viz", "plan", "math", "artifact", "chart", "figma", "picture"],
  software: ["programming", "webdev", "artifact", "chat"],
  repository: ["programming", "task", "chat"],
  file: ["document", "task", "chat"],
  errand: ["task", "chat"],
}

describe("page · each message goes where it asks", () => {
  const kept = { window: (globalThis as any).window, localStorage: (globalThis as any).localStorage, fetch: globalThis.fetch }
  before(() => {
    Object.assign(globalThis, {
      window: globalThis,
      localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
      fetch: async (_url: string, init: any) => {
        const { prompt, conversationHistory } = JSON.parse(init.body)
        const answer = buildSemanticIntentAnalysis({ rawUserRequest: prompt, conversationHistory, files: [] })
        return new Response(JSON.stringify({ ok: true, ...answer }), { status: 200, headers: { "content-type": "application/json" } })
      },
    })
  })
  after(() => { Object.assign(globalThis, kept) })

  const destination = async (message: string): Promise<string> => {
    const picture = await readPictureTurn(message, { messages: [], attachedIds: [], ask: async () => null } as any)
    if (picture?.kind === "draw" || picture?.kind === "edit") return "picture"
    if (detectCodingIntent(message).active) return "programming"
    const intent = await aiService.classifyIntent(message, [])
    if (intent === "doc" || intent === "ppt") return "document"
    if (intent === "webdev" || intent === "video") return intent
    if (shouldRouteTextPromptThroughAgenticRuntime(message, [])) return "task"
    return (intent !== "text" && pieceFor(intent as any)) || "chat"
  }

  for (const asks of Object.keys(RIGHT)) {
    it(`what asks for: ${asks}`, async () => {
      const wrong: string[] = []
      for (const { also = [], text } of messages.filter((message) => message.asks === asks)) {
        const where = await destination(text)
        if (![asks, ...also].some((kind) => (RIGHT[kind] || []).includes(where))) wrong.push(`${where} | ${text.slice(0, 160)}`)
      }
      assert.deepEqual(wrong, [])
    })
  }

  it("a Word, an Excel, a presentation or a PDF goes straight to who makes it", async () => {
    const office = messages.filter(({ asks, also, text }) => asks === "file" && !also && /\b(?:word|excel|exel|xlsx|power ?point|ppt|pdf)\b/i.test(text))
    const elsewhere: string[] = []
    for (const { text } of office) {
      const where = await destination(text)
      // With data to work out first, the chat does both: it calculates and makes the file.
      if (where !== "document" && where !== "task" && !(where === "chat" && (await aiService.classifyIntent(text, [])) === "agent_task")) elsewhere.push(`${where} | ${text.slice(0, 160)}`)
    }
    assert.ok(office.length > 40)
    assert.deepEqual(elsewhere, [])
  })
})

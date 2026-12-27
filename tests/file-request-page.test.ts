import assert from "node:assert/strict"
import path from "node:path"
import { after, before, describe, it } from "node:test"

import { aiService, shouldRouteTextPromptThroughAgenticRuntime } from "../lib/ai-service"

const backend = (file: string) => require(path.join(process.cwd(), "backend", file))
const { buildSemanticIntentAnalysis } = backend("src/services/agents/semantic-intent-router.js")
const said = backend("tests/fixtures/file-requests.json")

// The page decides by itself or asks the server's router; here the router answers in the same process.
describe("page · a file is made when it is ordered", () => {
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

  const wrong = async (messages: string[], isRight: (intent: string) => boolean) => {
    const found: Array<[string, string]> = []
    for (const message of messages) {
      const intent = await aiService.classifyIntent(message, [])
      if (!isRight(intent)) found.push([message, intent])
    }
    return found
  }
  const leavesTheChat = (intent: string) => ["doc", "ppt", "agent_task"].includes(intent)

  it("answers in the chat what only names one", async () => {
    assert.deepEqual(await wrong([...said.words, ...said.answered], (intent) => !leavesTheChat(intent)), [])
    assert.deepEqual(said.words.filter((message: string) => shouldRouteTextPromptThroughAgenticRuntime(message)), [])
    // A task may read the file that is there; it never makes another.
    assert.deepEqual(await wrong(said.readsTheOneThere, (intent) => !["doc", "ppt"].includes(intent)), [])
  })

  it("the first finding: «…presupuesto 120. Responde solo: Listo» is a message, not a document", async () => {
    const message = "Para una prueba, recuerda estos datos ficticios: proyecto Faro, color verde y presupuesto 120. Responde solo: Listo"
    assert.equal(await aiService.classifyIntent(message, []), "text")
  })

  it("still makes the ones that are ordered", async () => {
    // Without a verb or a format («ppt de la fotosíntesis», «crea un presupuesto mensual») it is the chat that makes it.
    const byTheChat = /^(?:ppt de|presupuesto mensual|informe de ventas)|\b(?:json|markdown|epub|documentacion tecnica|presupuesto mensual|modelo financiero|plan de marketing|contrato de prestación|formulario imprimible)\b/i
    assert.deepEqual(await wrong(said.file.filter((message: string) => !byTheChat.test(message)), leavesTheChat), [])
  })

  it("«una rama de la medicina» is not work on a repository, «clona mi repositorio» is", async () => {
    assert.deepEqual(await wrong([...said.notRepository, ...said.notLongRun], (intent) => !leavesTheChat(intent)), [])
    assert.deepEqual(await wrong([...said.repository, ...said.longRun], (intent) => intent === "agent_task"), [])
  })
})

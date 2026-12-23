import { fixturePort } from "./fixture-listener"
import { fork } from "node:child_process"
import { resolve } from "node:path"
import { expect, test as base, type Page } from "@playwright/test"
import { fixture } from "./workspace-app"

type Report = Record<string, unknown>
type Local = { api: string; events: Report[]; dropStream: () => void; releaseReader: () => void }

// The actual Next application talks over HTTP and SSE to a private, per-test
// Express process. Only account and provider responses, AI plan, tool effects
// and Prisma storage are doubles. No production server or credentials.
export const test = base.extend<{ local: Local; readerTransport: boolean; taskSummary: boolean }>({
  readerTransport: [false, { option: true }],
  taskSummary: [false, { option: true }],
  local: async ({ readerTransport, taskSummary }, runTest, info) => {
    const child = fork(resolve("backend/tests/helpers/workspace-http.cjs"), [], {
      env: {
        NODE_ENV: "test", SIRAGPT_COWORK_STORE_DIR: info.outputPath("isolated-store"),
        ...(taskSummary ? {
          SIRA_QA_CHAT_WORK: "1", AGENT_TASK_STORE_DIR: info.outputPath("work-snapshots"),
        } : {}),
        ...(readerTransport ? {
          SIRA_QA_READER_HTTP: "1", SIRAGPT_FAST_SEARCH_USER_RPM: "1",
          SIRAGPT_FAST_SEARCH_FREE_TIMEOUT_MS: "8800", SIRAGPT_FAST_SEARCH_DEADLINE_MS: "10500",
        } : {}),
      },
      execArgv: ["--require", resolve("scripts/workspace-qa/loopback.cjs")],
    })
    const events: Report[] = []
    child.on("message", (msg: Report) => {
      if (!("port" in msg)) events.push(msg)
    })
    try {
      const port = await fixturePort(child)
      const api = "http://127.0.0.1:" + port + "/api"
      await runTest({
        api, events, dropStream: () => child.send("disconnect-stream"),
        releaseReader: () => child.send("release-reader"),
      })
      expect(events.filter(e => e.failure || e.unexpected)).toEqual([])
    } finally {
      if (child.connected) child.disconnect()
      if (child.exitCode === null) child.kill()
    }
  },
})

export async function workspace(page: Page, api: string) {
  const state = await fixture(page)
  await page.route(/\/api\/(?:ai\/generate|agent\/permission|agent-runs\/fixture-trace-01\/activity|memory(?:\/[^/?]+|\/consolidation\/(?:run|[\w-]+\/revert))?|search\/reader)(?:\?.*)?$/, route => {
    const req = route.request()
    const u = new URL(req.url())
    if (!["127.0.0.1", "localhost"].includes(u.hostname)) return route.abort()
    return route.continue({ url: api + u.pathname.slice(4) + u.search })
  })
  return state
}

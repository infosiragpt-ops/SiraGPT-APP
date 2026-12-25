import { expect, type Page } from "@playwright/test"
import { fork, type ChildProcess } from "node:child_process"
import { resolve } from "node:path"
import { fixturePort } from "./fixture-listener"
import { fixture } from "./workspace-app"

type Report = Record<string, unknown>

async function connect(page: Page, port: number) {
  const state = await fixture(page, "ENTERPRISE", "owner")
  await page.route(/\/api\/(?:ai\/generate(?:\/replay)?|memory(?:\/status)?|search\/reader|chats\/workspace-chat(?:\/queue)?)(?:\?.*)?$/, route => {
    const request = route.request()
    const { hostname, pathname, search } = new URL(request.url())
    if (!["127.0.0.1", "localhost"].includes(hostname)) return route.abort()
    if (pathname.endsWith("/workspace-chat") && request.method() !== "GET") return route.fallback()
    return route.continue({
      url: "http://127.0.0.1:" + port + pathname + search,
      headers: { ...request.headers(), "x-sira-fixture": "loopback" },
    })
  })
  return state
}

export async function withGeneration(page: Page, argv: string[], run: (h: {
  state: Awaited<ReturnType<typeof connect>>
  events: Report[]
  child: ChildProcess
  /** Another page of the same person, in another browser. */
  join: (other: Page) => ReturnType<typeof connect>
}) => Promise<void>) {
  const events: Report[] = []
  const child = fork(resolve("backend/tests/helpers/generate-browser.cjs"), argv, {
    env: { NODE_ENV: "test", LANG: "C.UTF-8", PATH: process.env.PATH },
    execArgv: ["--require", resolve("scripts/workspace-qa/loopback.cjs")],
  })
  child.on("message", (message: Report) => {
    if (!("port" in message)) events.push(message)
  })
  try {
    const port = await fixturePort(child)
    await run({ state: await connect(page, port), events, child, join: other => connect(other, port) })
  } catch (error) {
    console.error("Local fixture events", JSON.stringify(events.slice(-16)))
    throw error
  } finally {
    if (child.connected) child.disconnect()
    await expect.poll(() => child.exitCode, { timeout: 5_000 }).toBe(0).catch(() => child.kill())
  }
}

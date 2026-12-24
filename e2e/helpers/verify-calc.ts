import { test, type TestInfo } from "@playwright/test"
import { execFile } from "node:child_process"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { promisify } from "node:util"

const run = promisify(execFile)

// Calc alone took 65–80 seconds for a four-row file on a shared CI host.
// Limit the native conversion independently. Give the browser back only
// the time actually spent here, not the whole conversion timeout.
export async function verifyWithCalc(
  info: TestInfo, home: string, output: string, files: [string, ...string[]], format: "xlsx" | "pdf" = "xlsx",
) {
  const env: NodeJS.ProcessEnv = { NODE_ENV: "test", HOME: home, LANG: "C.UTF-8", TMPDIR: home, PATH: process.env.PATH }
  const profile = pathToFileURL(join(home, "profile")).href
  const before = info.timeout
  const timeout = 120_000 * files.length
  const started = performance.now()
  if (before) info.setTimeout(before + timeout)
  try {
    await test.step("Open the downloaded workbook in an isolated Calc profile", async () => {
      await run("soffice", ["-env:UserInstallation=" + profile, "--headless", "--norestore", "--convert-to",
        format === "pdf" ? "pdf" : "xlsx:Calc Office Open XML", "--outdir", output, ...files], { env, timeout })
    })
  } finally {
    const spent = Math.min(timeout, Math.ceil(performance.now() - started))
    if (before) info.setTimeout(before + spent)
  }
  return env
}

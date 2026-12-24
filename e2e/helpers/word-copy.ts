import { expect, type TestInfo } from "@playwright/test"
import { mkdir, writeFile } from "node:fs/promises"
import { promisify } from "node:util"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { execFile } from "node:child_process"

const run = promisify(execFile)

export async function checkWordOutput(original: Buffer, revised: Buffer, info: TestInfo, feature: "layout" | "tables" | "contents") {
  const path = info.outputPath(feature)
  await mkdir(path, { recursive: true })
  await writeFile(join(path, "source.docx"), original)
  await writeFile(join(path, "revised.docx"), revised)
  if (process.env.SIRA_TEST_LIBREOFFICE !== "1") return
  const env: NodeJS.ProcessEnv = { NODE_ENV: "test", PATH: process.env.PATH, HOME: path, TMPDIR: path, LANG: "C.UTF-8" }
  const profile = pathToFileURL(join(path, "profile")).href
  await run("soffice", ["-env:UserInstallation=" + profile, "--headless", "--norestore", "--convert-to", "pdf",
    "--outdir", path, join(path, "revised.docx")], { env, timeout: 45_000 })
  const script = resolve("scripts/workspace-qa/check-word-" + feature + ".py")
  const result = await run("python3", ["-I", "-B", script, path], { env, timeout: 18_000 })
  expect(result.stdout).toContain({
    layout: "Verified two pages", tables: "Verified two tables", contents: "Verified five internal destinations",
  }[feature])
  if (feature === "contents") {
    const script = resolve("scripts/workspace-qa/check-agent-contents.py")
    const verified = await run("python3", ["-I", "-B", script, path], { env, timeout: 18_000 })
    expect(verified.stdout).toContain("Verified exact second heading and index update")
    return join(path, "agent.docx")
  }
}

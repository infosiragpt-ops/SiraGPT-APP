import { execFileSync } from "node:child_process"
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { strict as assert } from "node:assert"

type Example = { path: string; original: string; text: string }

// Paths and contents come only from the synthetic examples in these tests.
// Never point Git at the actual checkout, a user's Git config, or a remote.
export function verifyDraftPatch(data: Buffer | string, files: Example[]) {
  const cwd = mkdtempSync(join(tmpdir(), "sira-patch-"))
  const env: NodeJS.ProcessEnv = { NODE_ENV: "test", PATH: process.env.PATH, HOME: cwd, GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0", LANG: "C" }
  function apply(...args: string[]) {
    execFileSync("git", ["-c", "core.autocrlf=false", "apply", "--whitespace=nowarn", ...args, "-"],
      { cwd, env, input: data, stdio: "pipe" })
  }
  function check(key: "original" | "text") {
    for (const file of files) {
      const bytes = readFileSync(join(cwd, file.path))
      assert.ok(bytes.equals(Buffer.from(file[key], "utf8")), file.path + " differs from " + key)
    }
  }
  try {
    execFileSync("git", ["init", "-q", "--template="], { cwd, env })
    for (const file of files) {
      assert.ok(!file.path.startsWith("/") && !file.path.split("/").some(p => !p || p.startsWith(".")))
      const path = join(cwd, file.path)
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, file.original, "utf8")
    }
    apply("--check")
    check("original")
    apply()
    check("text")
    apply("--reverse", "--check")
    apply("--reverse")
    check("original")
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}

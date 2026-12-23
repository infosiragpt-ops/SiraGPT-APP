import { execFileSync } from "node:child_process"
import path from "node:path"

export const bookText = "# Agua y arena\nEntrada\n## La costa\nLínea **repetida**.\n## La costa\nLínea **repetida**.\n### Notas\n- Uno\n- Dos"
const env = { PATH: process.env.PATH, LANG: "C.UTF-8", NODE_ENV: "test" as const, HOME: process.env.HOME }

export function pandocBook(format: "epub2" | "epub3") {
  return execFileSync("pandoc", ["-f", "markdown", "-t", format, "--metadata=title:Agua", "--metadata=lang:es"], {
    input: "# Norte\n\nEntrada **del puerto**.\n\n# Sur\n\nEntrada **del puerto**.\n", timeout: 15000, env,
  })
}

export function checkEpub(input: Buffer) {
  const report = JSON.parse(execFileSync("python3", ["-I", "-B", path.resolve("scripts/workspace-qa/check-epub.py")], {
    input, timeout: 15000, encoding: "utf8", env,
  })) as { title: string; labels: string[]; text: string; pages: number }
  const content = execFileSync("pandoc", ["--sandbox", "-f", "epub", "-t", "plain", "--wrap=none"], {
    input, timeout: 15000, encoding: "utf8", env,
  })
  return { ...report, content }
}

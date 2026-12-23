import { execFileSync } from "node:child_process"
import path from "node:path"

/** Synthetic input only. Designed to be shared by Vitest and Playwright. */
export function checkNotebooks(payloads: string[]) {
  const python = process.env.SIRA_TEST_NBFORMAT_PYTHON || "/usr/bin/python3"
  const script = path.resolve("scripts/workspace-qa/check-notebook.py")
  return JSON.parse(execFileSync(python, ["-I", "-B", script], {
    encoding: "utf8", timeout: 25000, input: JSON.stringify(payloads),
    env: { NODE_ENV: "test", PATH: "/usr/bin:/bin", LANG: "C.UTF-8", HOME: process.env.HOME },
  })) as number[][]
}

export const question = "print('🪐')\nprint(2)"
export const forbidden = "window.SIRA_RAN=1"
export const sampleNotebook = (minor = 5) => JSON.stringify({
  nbformat: 4, nbformat_minor: minor,
  metadata: {
    kernelspec: { name: "python3", display_name: "Python 3" },
    widgets: { "application/vnd.jupyter.widget-state+json": { state: { count: 1 } } },
    custom: { original: "SAFE_LARGE_ID" },
  },
  cells: [
    {
      cell_type: "markdown", metadata: { tags: ["title"] },
      source: ["# Noticias\n", "![Dato](attachment:file.png)"],
      attachments: { "file.png": { "image/png": "YWJj" } },
    },
    ...[1, 2].map(n => ({
      cell_type: "code", metadata: { trusted: true, execution: {}, ExecuteTime: {}, tags: ["lab"] },
      source: n === 1 ? question : ["print('🪐')\r\n", "print(2)"],
      execution_count: n,
      outputs: [
        { output_type: "stream", name: "stdout", text: ["Mensaje " + n] },
        { output_type: "display_data", metadata: {}, data: {
          "application/json": { original: "SAFE_LARGE_ID" },
          "text/html": "<img src='https://example.invalid/forbidden.png' onerror='" + forbidden + "'>",
        } },
      ],
    })),
    { cell_type: "raw", metadata: {}, source: "<script>" + forbidden + "</script>" },
  ].map((cell, i) => minor === 5 ? { id: ["sira-1", "code1", "code2", "raw"][i], ...cell } : cell),
}, null, 2).replaceAll('"SAFE_LARGE_ID"', "99345678901234567890")

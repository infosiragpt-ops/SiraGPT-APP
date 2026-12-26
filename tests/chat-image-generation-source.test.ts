import assert from "node:assert/strict"
import { describe, it } from "node:test"
import fs from "node:fs"
import path from "node:path"

const aiRoutePath = path.join(process.cwd(), "backend", "src", "routes", "ai.js")

const aiRoute = fs.readFileSync(aiRoutePath, "utf8")
const madeFile = fs.readFileSync(path.join(process.cwd(), "backend", "src", "services", "media", "made-file.js"), "utf8")

describe("chat image generation resilience source contract", () => {
  it("keeps image generation alive after mobile/proxy socket close when a chat can persist the result", () => {
    assert.match(
      aiRoute,
      /if\s*\(!detachOnDisconnect\)\s*\{\s*requestAbortController\.abort\(\);\s*\}/,
      "server should only abort a closed image request before a valid chat persistence target exists"
    )
    assert.match(
      aiRoute,
      /requestAbortController\.signal\.aborted\s*&&\s*!clientDisconnected/,
      "server should not treat a disconnected mobile/proxy socket as a real user abort"
    )
  })

  it("stores generated upload URLs as public-safe relative paths unless a public media base is configured", () => {
    assert.match(
      madeFile,
      /function\s+publicUploadUrl\(/,
      "server should centralize upload URL construction"
    )
    assert.match(
      madeFile,
      /url:\s*publicUploadUrl\(`\/uploads\/images\/\$\{filename\}`\)/,
      "generated image messages should not bake stale localhost BASE_URL values into chat files"
    )
    assert.doesNotMatch(
      aiRoute,
      /const\s+imageUrl\s*=\s*`\$\{baseUrl\}\/uploads\/images\/\$\{filename\}`/,
      "generated image URL must not use BASE_URL/PORT fallback"
    )
  })
})

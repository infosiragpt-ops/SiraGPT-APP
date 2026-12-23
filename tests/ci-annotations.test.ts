import assert from "node:assert/strict"
import path from "node:path"
import { it } from "node:test"

const annotate = require(path.resolve("backend/scripts/ci-test-annotations.cjs"))
const { reportBlockedDependencies } = require(path.resolve("scripts/lib/ci-dependency-annotations.cjs"))

it("summarizes only failed test locations without interpolating test contents", async () => {
  const data = { name: "random\n::warning::fixture", file: path.resolve("tests/nested/a.test.js"), line: 24 }
  const messages = []
  for await (const message of annotate([
    { type: "test:pass", data },
    { type: "test:stdout", data },
    ...[data, data, { ...data, line: 10, todo: true }, { ...data, file: "tests/../file.test.js" },
      { ...data, file: "tests/a\n::warning::something.test.js" }].map(item => ({ type: "test:fail", data: item })),
  ])) messages.push(message)
  assert.deepEqual(messages, [
    "::error file=backend/tests/nested/a.test.js,line=24,title=Backend test failed::tests/nested/a.test.js:24\n",
  ])
})

it("summarizes only unique package names in Actions, preserving workspace paths", () => {
  const messages: string[] = []
  const emit = (line: string) => messages.push(line)
  reportBlockedDependencies("root", ["alpha"], {}, emit)
  assert.deepEqual(messages, [])
  const ci = { GITHUB_ACTIONS: "true" }
  reportBlockedDependencies("backend", ["@test/library", "fake\n::error::value", "@test/library"], ci, emit)
  reportBlockedDependencies("root", ["pkg-name", "%0a", "../item"], ci, emit)
  assert.deepEqual(messages, [
    "::error file=backend/package-lock.json,title=Production dependency check::Review locked dependency @test/library",
    "::error file=package-lock.json,title=Production dependency check::Review locked dependency pkg-name",
  ])
})

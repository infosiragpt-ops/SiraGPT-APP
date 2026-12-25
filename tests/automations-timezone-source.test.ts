import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import ts from "typescript"

// Source guards for the automations time-zone plumbing: the composer sends
// the browser's IANA zone with every chat turn, and the AI route hands it to
// the agent tools so «mañana a las 9» is the user's 09:00.

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), "utf8")

test("lib/api.ts sends the client time zone on every /ai/generate turn, guarded against Intl failures", () => {
  const api = read("lib/api.ts")
  assert.match(api, /skills\?: string\[\]; timeZone\?: string \}/)
  assert.match(api, /export function resolveClientTimeZone\(\): string \| undefined \{\s*try \{\s*const tz = Intl\.DateTimeFormat\(\)\.resolvedOptions\(\)\.timeZone/)
  const seal = api.slice(api.indexOf("function sealGenerateRequest("), api.indexOf("export type GenerateStreamError"))
  assert.match(seal, /timeZone: data\.timeZone \?\? resolveClientTimeZone\(\),/)
  // A turn that leaves now and one that waits in the cloud are sealed alike.
  assert.equal(api.split("sealGenerateRequest(").length, 4)
})

// Follow the actual call. A nearby field on a different object cannot supply
// the zone, and adding unrelated options between the two fields is harmless.
function toolTimeZone(source: string): string | undefined {
  const file = ts.createSourceFile("ai.js", source, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS)
  function field(object: ts.Node | undefined, key: string) {
    if (!object || !ts.isObjectLiteralExpression(object)) return
    const matches = object.properties.filter(prop => prop.name?.getText(file) === key)
    if (matches.length === 1 && ts.isPropertyAssignment(matches[0])) return matches[0].initializer
  }
  function visit(node: ts.Node): string | undefined {
    if (ts.isCallExpression(node) && node.expression.getText(file) === "agenticStream.runAgenticChat") {
      const context = field(node.arguments[0], "toolContext")
      if (field(context, "chatId")?.getText(file) === "canPersist ? chatId : null") {
        return field(context, "timeZone")?.getText(file)
      }
    }
    return ts.forEachChild(node, visit)
  }
  return visit(file)
}

test("the AI route validates the zone and exposes it to the harness tool context", () => {
  const route = read("backend/src/routes/ai.js")
  assert.match(route, /body\('timeZone'\)\.optional\(\{ nullable: true \}\)\.isString\(\)\.isLength\(\{ max: 64 \}\)/)
  const zone = toolTimeZone(route)
  assert.ok(zone, "expected chatId and timeZone in the same agenticStream.runAgenticChat toolContext")
  assert.match(zone, /^\(\(\) => \{\s*const raw = typeof req\.body\?\.timeZone === 'string' \? req\.body\.timeZone\.trim\(\) : '';\s*if \(!raw \|\| raw\.length > 64\) return 'UTC';\s*try \{ Intl\.DateTimeFormat\(undefined, \{ timeZone: raw \}\); return raw; \} catch \(_\) \{ return 'UTC'; \}\s*\}\)\(\)$/)
})

test("only a direct time zone in the same chat tool context counts, in either order", () => {
  const call = (options: string) => toolTimeZone("agenticStream.runAgenticChat({" + options + "})")
  const chat = "chatId: canPersist ? chatId : null"
  const zone = "timeZone: verifiedZone"
  assert.equal(call("toolContext: {" + zone + ", " + chat + "}"), "verifiedZone")
  assert.equal(call("toolContext: {" + chat + ", " + zone + "}"), "verifiedZone")
  assert.equal(call("toolContext: {" + chat + "}, " + zone), undefined)
  assert.equal(call("toolContext: {" + chat + ", other: {" + zone + "}}"), undefined)
  assert.equal(call("toolContext: {chatId: chatId, " + zone + "}"), undefined)
})

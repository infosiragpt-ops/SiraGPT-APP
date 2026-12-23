import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { readFileSync, existsSync } from "node:fs"
import { join } from "node:path"

/**
 * Source-level contract tests for the Enterprise Agents SDK tool layer.
 * Avoids spinning an LLM; validates the sandbox surface is present and safe.
 */

const ROOT = process.cwd()

describe("Agents SDK tools surface", () => {
  it("ships a real tool executor (not placeholders)", () => {
    const tools = readFileSync(join(ROOT, "server/agents/tools.ts"), "utf8")
    assert.match(tools, /export async function executeTool/)
    assert.match(tools, /case "read"/)
    assert.match(tools, /case "write"/)
    assert.match(tools, /case "edit"/)
    assert.match(tools, /case "bash"/)
    assert.match(tools, /case "glob"/)
    assert.match(tools, /case "grep"/)
    assert.match(tools, /case "web_search"/)
    assert.match(tools, /case "web_fetch"/)
    assert.match(tools, /resolveInRoot/)
    assert.match(tools, /getEffectiveToolAllowSet/)
    assert.match(tools, /bash deshabilitado/)
    assert.doesNotMatch(tools, /(?:node:)?child_process/)
    assert.doesNotMatch(tools, /result placeholder/)
  })

  it("run route executes tools instead of stubbing them", () => {
    const route = readFileSync(join(ROOT, "app/api/agents/run/route.ts"), "utf8")
    assert.match(route, /executeTool/)
    assert.match(route, /createWorkspace/)
    assert.match(route, /tool_result/)
    assert.doesNotMatch(route, /result placeholder/)
  })

  it("registers the enterprise-builder agent", () => {
    const path = join(ROOT, "agents/enterprise-builder.toml")
    assert.equal(existsSync(path), true)
    const raw = readFileSync(path, "utf8")
    assert.match(raw, /id = "enterprise-builder"/)
    assert.match(raw, /write = true/)
    assert.match(raw, /spawn_subagent = true/)
  })

  it("apps page mounts Codex App Builder + Agents SDK tabs", () => {
    const page = readFileSync(join(ROOT, "app/apps/page.tsx"), "utf8")
    assert.match(page, /CodexAgentPanel/)
    assert.match(page, /surface="apps"/)
    assert.match(page, /AgentsList/)
    assert.match(page, /Agents SDK/)
  })

  it("codex apps panel auto-bootstraps workspace and offers enterprise starters", () => {
    const panel = readFileSync(join(ROOT, "components/codex/codex-agent-panel.tsx"), "utf8")
    assert.match(panel, /createProject\(hint/)
    // The first send keeps the same in-flight reservation across project
    // creation. The mounted panel test also races Enter and a click here.
    assert.match(panel, /if \(!current\(view\) \|\| busy \|\| active \|\| interruption \|\| view\.sending \|\| view\.stopping\) return "not-started"/)
    assert.match(panel, /createProject\(hint \|\| undefined, true\)/)
    assert.match(panel, /view: chooseProject\(p, sending\)/)
    assert.match(panel, /busy=\{busy\}/)
    assert.match(panel, /CRM de ventas/)
    assert.match(panel, /enterprise_analyst/)
    assert.match(panel, /buildAutonomousPrompt/)
    // A first send can create its project, but an unresolved stream receipt
    // blocks resubmission. The mounted tests exercise both transitions.
    assert.match(panel, /<Composer[\s\S]*?disabled=\{Boolean\(interruption\)\}/)
    assert.match(panel, /surface=\{surface === "apps" \? "apps" : "code"\}/)
    assert.match(panel, /tier: surface === "apps" \? "power" : DEFAULT_TIER/)
  })
})

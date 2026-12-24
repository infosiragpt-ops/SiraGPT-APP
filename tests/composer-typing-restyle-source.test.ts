import assert from "node:assert/strict"
import { describe, it } from "node:test"
import fs from "node:fs"
import { createRequire } from "node:module"
import path from "node:path"

const root = process.cwd()
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8")
const requireFromRoot = createRequire(path.join(root, "package.json"))
const tailwindConfig = requireFromRoot("./tailwind.config.js")

const chat = read("components/chat-interface-enhanced.tsx")
const globals = read("app/globals.css")
const workspace = read("components/chat/workspace.css")

/** The rules that Tailwind writes for the classes of an answer. */
async function proseRules(plugins: unknown[]): Promise<string[]> {
  const result = await requireFromRoot("postcss")([
    requireFromRoot("tailwindcss")({
      ...tailwindConfig,
      content: [{ raw: '<div class="prose prose-sm prose-neutral dark:prose-invert prose-p:my-2 prose-a:underline"></div>' }],
      plugins,
    }),
  ]).process("@tailwind components;@tailwind utilities;", { from: undefined })
  const rules: string[] = []
  result.root.walkRules(/prose/, (rule: { selector: string; nodes: Array<{ prop: string; value: string }> }) => {
    rules.push(`${rule.selector} { ${rule.nodes.map(({ prop, value }) => `${prop}: ${value}`).join("; ")} }`)
  })
  return rules
}

/**
 * A key typed in the composer changes the composer only. In a long chat with
 * formulas each of these made the browser restyle the WHOLE page on every key:
 * 0.5-1 s in Chrome on a slow computer, up to 9 s in Safari. The browser side
 * is measured in e2e/chat-composer-stable-size.spec.ts.
 */
describe("typing in the composer does not restyle the conversation", () => {
  it("marks <body> for the sidebar rules instead of searching the page with :has()", () => {
    assert.doesNotMatch(workspace.replace(/\/\*[\s\S]*?\*\//g, ""), /(?:body|html|:root)[^{},]*:has\(/)
    assert.doesNotMatch(read("components/ui/sidebar.tsx"), /className=\{cn\("group\/sidebar-wrapper[^"]*has-\[/)

    // The chat sets the mark exactly while workspace.css has rules that read it.
    const rulesReadMark = /^(?:\.dark )?body\[data-sira-workspace\] /m.test(workspace)
    assert.equal(chat.includes("<WorkspaceBodyMark />"), rulesReadMark, "remove WorkspaceBodyMark when no rule reads it")
    if (!rulesReadMark) return
    const mark = chat.slice(chat.indexOf("function WorkspaceBodyMark()"), chat.indexOf("export default function ChatInterface()"))
    assert.match(mark, /React\.useLayoutEffect\(\(\) => \{\s*mountedWorkspaces \+= 1\s*document\.body\.dataset\.siraWorkspace = ""/)
    assert.match(mark, /mountedWorkspaces -= 1\s*if \(mountedWorkspaces === 0\) delete document\.body\.dataset\.siraWorkspace/)
  })

  it("compiles the same answer styles as the typography plugin, without the not-prose search", async () => {
    const own = await proseRules(tailwindConfig.plugins)
    const plugin = await proseRules([requireFromRoot("@tailwindcss/typography")])
    const search = /:not\(:where\(\[class~="not-prose"\],\s*\[class~="not-prose"\] \*\)\)/g

    assert.ok(plugin.filter((rule) => rule.match(search)).length > 50, "the plugin still writes the search that the config removes")
    assert.deepEqual(own.filter((rule) => rule.includes("not-prose")), [])
    assert.deepEqual(own, plugin.map((rule) => rule.replace(search, "")))
    assert.doesNotMatch(globals, /not-prose/)
  })

  it("writes the composer height on the message list only, and does not let it inherit", () => {
    assert.match(globals, /@property --chat-composer-height \{\s*syntax: "<length>";\s*inherits: false;\s*initial-value: 112px;\s*\}/)
    assert.doesNotMatch(globals, /--chat-textarea-max-height/)
    assert.doesNotMatch(chat, /setPx\("--chat-(?:composer|textarea-max)-height"/)
    assert.match(chat, /const chatLog = chatLogRef\.current;[\s\S]{0,260}if \(chatLog && chatLog\.style\.getPropertyValue\("--chat-composer-height"\) !== dockHeight\) \{\s*chatLog\.style\.setProperty\("--chat-composer-height", dockHeight\);/)
  })

  it("keeps the scroll area around the messages out of the composer's renders", () => {
    const transcript = chat.slice(chat.indexOf("const ChatTranscript = React.memo("), chat.indexOf("let mountedWorkspaces = 0"))
    assert.match(transcript, /<ScrollArea className="chat-message-scroll [^"]*" ref=\{scrollAreaRef\} viewportRef=\{viewportRef\}>/)
    assert.match(transcript, /<ChatMessageList \{\.\.\.list\} \/>/)
    assert.equal(chat.match(/<ScrollArea className="chat-message-scroll /g)?.length, 1)
  })

  it("does not set composer state to the value it already has on each key", () => {
    assert.match(chat, /openComposerMenusRef\.current = \{ slash: slashMenuOpen, mention: mentionMenuOpen \|\| mentionTrigger !== null \};/)
    assert.match(chat, /if \(filter === null\) \{\s*if \(openComposerMenusRef\.current\.slash\) setSlashMenuOpen\(false\);/)
    assert.match(chat, /\} else if \(!mention && openComposerMenusRef\.current\.mention\) \{\s*setMentionMenuOpen\(false\);\s*setMentionTrigger\(null\);/)
    assert.match(chat, /if \(composerTextOverflowsRef\.current !== nextOverflow\) \{\s*composerTextOverflowsRef\.current = nextOverflow;\s*setComposerTextOverflows\(nextOverflow\);/)
    // A new function on each render makes the closed picker report its search.
    assert.match(chat, /onSearchChange=\{setMentionSearchQuery\}/)
  })
})

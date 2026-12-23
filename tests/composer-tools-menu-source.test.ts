import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"
import { pinScope } from "../lib/agentes-coding/editor-pins"
import { describe, it } from "node:test"

const chat = readFileSync(path.join(process.cwd(), "components/chat-interface-enhanced.tsx"), "utf8")

describe("composer tools menu", () => {
  it("names the upload action Subir documento and keeps Música before Memoria", () => {
    assert.match(chat, /Subir documento/)
    assert.doesNotMatch(chat, /Subir archivos/)
    const music = chat.indexOf("isMusicGenerationActive ? 'Música activa' : 'Música'")
    const memory = chat.indexOf(">Memoria</div>", music)
    assert.ok(music > 0, "music label missing")
    assert.ok(memory > music, "Memoria must follow Música")
    assert.match(chat, /openSettingsSection\("capabilities"\)/)
  })

  it("keeps code out of the tools menu and opens the bound workspace from the right header", () => {
    const skills = chat.indexOf("<SkillsMenu skills={composerSkills}")
    const search = chat.indexOf("{/* Web Search */}", skills)
    assert.ok(skills > 0 && search > skills)
    assert.doesNotMatch(chat, /composer-open-code/)
    const header = chat.slice(chat.indexOf('className="chat-header-actions'), chat.indexOf('{/* Complete Chat Share Button'))
    assert.match(header, /codeWorkspace &&/)
    assert.match(header, /data-testid="chat-code-button"/)
    assert.match(header, /void openCodePanel\(\)/)
    assert.match(header, /disabled=\{codeOpening\}/)
    assert.match(chat, /chatId=\{currentChat.id\} userId=\{user\?\.id\}/)
    assert.match(chat, /const codeDraftBuffer = useEditorDraftBuffer\(user\?\.id, currentChat\?\.id, codeWorkspace\?\.projectId\)/)
    assert.match(chat, /<ChatCodingPanel key=\{codeDraftBuffer\?\.scope\}[^>]*draftBuffer=\{codeDraftBuffer\}/,
      "the access-gated editor must remount using the active draft scope")
  })

  it("resets the editor on any owner, chat or project change, even when IDs contain delimiters", () => {
    const active = pinScope("team:a", "chat", "repo:1")
    assert.ok(active)
    assert.equal(active, pinScope("team:a", "chat", "repo:1"))
    for (const other of [
      pinScope("team:b", "chat", "repo:1"),
      pinScope("team:a", "other", "repo:1"),
      pinScope("team:a", "chat", "repo:2"),
      pinScope("team", "a:chat", "repo:1"),
      pinScope("team:a", "chat:repo", "1"),
    ]) {
      assert.ok(other)
      assert.notEqual(active, other)
    }
    assert.equal(pinScope(undefined, "chat", "repo:1"), null)
    assert.equal(pinScope("team:a", undefined, "repo:1"), null)
    assert.equal(pinScope("team:a", "chat", null), null)
  })
})

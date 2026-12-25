import assert from "node:assert/strict"
import { describe, it } from "node:test"
import fs from "node:fs"
import path from "node:path"

const source = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), "utf8")

describe("/agentes composer · «+ → Skills» (claude.ai style)", () => {
  const chat = source("components/chat-interface-enhanced.tsx")

  it("puts Skills right under «Subir documento» and drops «Modo de voz» from the menu", () => {
    const upload = chat.indexOf('<div className="liquid-label font-medium text-sm">Subir documento</div>')
    const skills = chat.indexOf("{composerSkills ? <SkillsMenu skills={composerSkills} /> : null}")
    const web = chat.indexOf("{isWebSearchActive ? 'Búsqueda web activa' : 'Búsqueda web'}")
    assert.ok(upload > 0 && skills > upload && web > skills, "Skills sits between upload and web search")
    assert.doesNotMatch(chat, /<div className="liquid-label font-medium text-sm">Modo de voz<\/div>/)
  })

  it("sends the captured skills and consumes only that turn's chips", () => {
    assert.match(chat, /skills: composerSkills\.selectedNames,/)
    assert.match(chat, /const skillSettings = pickedSkills\.length \? \{ skills: pickedSkills \} : \{\}/)
    assert.match(chat, /if \(!queuedSend && pickedSkills\.length\) composerSkills\.consume\(\)/)
    assert.match(chat, /if \(pickedSkills\.length\) composerSkills\.consume\(\)\s+pendingMsgQueueRef\.current\.push\(queuedItem\)/)
    assert.match(chat, /const turnSkills = options\.queuedSkills \?\? composerSkills\.selectedNames/)
    assert.match(chat, /\.\.\.waitingChoices\(bgNext\),/)
    const turn = source("lib/chat/turn-request.ts")
    assert.match(turn, /export const waitingChoices = [\s\S]*?skills: choices\?\.skills,[\s\S]*?\n\}\)/)
    assert.match(turn, /\.\.\.\(choices\.skills\?\.length \? \{ skills: choices\.skills\.slice\(0, 3\) \} : \{\}\),\n  \}\n/)
    assert.match(chat, /\.\.\.\(turnSkills\.length \? \{ skills: turnSkills \} : \{\}\)/)
    const ctx = source("lib/chat-context-integrated.tsx")
    assert.match(ctx, /\{ skills: options\.skills\.slice\(0, 3\) \}/)
    // A research export is deliberately limited to its approved sources.
    // Ordinary document turns keep the same selection and three-skill cap.
    const start = ctx.indexOf("const docRequest = {")
    const end = ctx.indexOf("(ev: any)", start)
    assert.ok(start > 0 && end > start)
    const doc = ctx.slice(start, end)
    assert.match(doc, /!options\?\.researchArtifact && options\?\.skills\?\.length \? \{ skills: options\.skills\.slice\(0, 3\) \} : \{\}/)
    assert.match(doc, /await apiClient\.generateDocStream\(\s*docRequest,/)
  })

  it("shows picked skills as removable chips", () => {
    const chips = source("components/chat/skill-chips.tsx")
    assert.match(chips, /data-testid=\{`chat-skill-chip-\$\{skill\.name\}`\}/)
    assert.match(chips, /aria-label=\{`Quitar la skill /)
    assert.match(chat, /<SkillChips skills=\{composerSkills\} \/>/)
  })
})

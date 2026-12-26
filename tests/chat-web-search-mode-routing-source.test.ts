import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { describe, it } from "node:test"

// Prod 2026-09-27: the composer auto-activates the «Búsqueda web» chip for
// «noticias de hoy en Lima», and with the chip on every send ran the academic
// batch search (arXiv, Crossref…), which died at 136 s with «Búsqueda fallida».
const chatInterface = readFileSync("components/chat-interface-enhanced.tsx", "utf8")
const chatContext = readFileSync("lib/chat-context-integrated.tsx", "utf8")
const turnRequest = readFileSync("lib/chat/turn-request.ts", "utf8")

describe("«Búsqueda web» chip routing", () => {
  it("sends only scholarly asks to the academic batch search", () => {
    assert.match(chatInterface, /const speaksOfArticles = !slash && !selectedReaderTurn && !codingWorkspace &&\s+!wantsDesktop && !foreground && !mediaUnderstandingTurn && !sandboxDecision\.route &&\s+shouldUseDedicatedAcademicSearch\(msg, \{\s*attachmentCount: composerFiles\.length,\s*customGptId: currentChat\?\.customGptId,/)
    assert.match(chatInterface, /const shouldUseAcademicSearch = researchCommand \|\| \(speaksOfArticles && publicSearchAllowed\)/)
    assert.match(chatInterface, /if \(researchCommand \|\| \(speaksOfArticles && namesItsTopic\(msg\)\)\) \{\s*const issue = publicSearchAllowed \? researchQueryIssue\(msg\)/)
    // Its question is on screen before the search is asked, as the task of its chat.
    const academic = chatInterface.lastIndexOf("if (shouldUseAcademicSearch && !readAsWritten) {")
    const painted = chatInterface.indexOf("const assistantPlaceholder =")
    assert.ok(painted > 0 && academic > painted)
    // Read with its chat first: «dame los artículos en APA» is answered there.
    assert.match(chatInterface.slice(academic, academic + 1600), /await readArticlesTurn\(msg, \{[\s\S]*if \(articles\) \{[^}]*\}[^}]*await makePiece\('research', msg, \{ request, idempotencyKey \}, cloudTurn\)/)
    assert.match(chatInterface, /const turnWebSearch = choices\.webSearchMode === "dedicated"/)
    assert.match(chatInterface, /webSearchMode: isWebSearchActive \? "dedicated" : undefined/)
    assert.doesNotMatch(chatInterface, /if \(isWebSearchActive \|\| shouldUseAcademicSearch\)/)
  })

  it("answers every other ask in the chat with a forced web search", () => {
    assert.match(chatInterface, /const webSearchSettings = turnWebSearch \? \{ webSearchMode: 'dedicated' as const \} : \{\}/)
    assert.equal((chatInterface.match(/\.\.\.webSearchSettings,/g) || []).length, 2, "a new chat and a follow-up both carry it")
    assert.match(turnRequest, /\.\.\.\(choices\.webSearchMode === "dedicated" \? \{ webSearchMode: "dedicated" \} : \{\}\),/)
    const firstTurn = chatContext.slice(chatContext.indexOf("const delivered = await addMessage(initialContent"))
    assert.match(firstTurn, /fromComposerQueue: options\?\.fromComposerQueue,[^}]*imageQuality: options\?\.imageQuality, webSearchMode: options\?\.webSearchMode, skills: options\?\.skills,?\s*\}\);/)
    assert.match(firstTurn, /if \(options\?\.fromComposerQueue && !delivered\) return/)
  })
})

import assert from "node:assert/strict"
import { describe, it } from "node:test"
import fs from "node:fs"
import path from "node:path"

const source = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), "utf8")

/**
 * Luis (2026-12-24): the header is «Contraer barra lateral» and, on the same
 * row, «Chat agéntico · Coding». The chat header shows the same pair, at the
 * left, while the sidebar is closed: nothing sits in the centre of the page.
 * The mark stays in the collapsed rail.
 */
describe("sidebar header", () => {
  const sidebar = source("components/app-sidebar.tsx")
  const chat = source("components/chat-interface-enhanced.tsx")

  it("opens with the collapse toggle and the two modes beside it", () => {
    const start = sidebar.indexOf("<SidebarHeader")
    const header = sidebar.slice(start, sidebar.indexOf("</SidebarHeader>"))
    const toggle = header.indexOf('aria-label="Contraer barra lateral ⌘B"')
    const modes = header.indexOf("<WorkspaceModes mode={isOnChatPage ? syncedWorkspaceMode : null} onSelect={selectWorkspaceMode} />")
    assert.ok(toggle > 0 && modes > toggle)
    assert.doesNotMatch(header, /sidebar-brand|SiraGPT\s*<\/span>/)
    assert.match(sidebar, /const HEADER_TOGGLE_BTN =\s*\n\s*"[^"]*\bh-8 w-8\b[^"]*"/)
    assert.doesNotMatch(sidebar, /<NotificationCenter \/>|MessageSquarePlus|aria-label="(?:Nuevo agente ⌘N|Atrás|Adelante)"/)
    // «Nuevo agente» still exists as the first nav row (and ⌘N).
    assert.match(sidebar, /onClick=\{handleNewChat\}/)
  })

  it("shows one pair at a time, and one browser button", () => {
    const start = chat.indexOf('className="chat-header-left')
    assert.match(chat.slice(start, start + 1700), /\{!\(isSidebarMobile \? sidebarOpenMobile : sidebarOpen\) && \(\s*<WorkspaceModes /)
    assert.equal(chat.match(/<WorkspaceModes /g)?.length, 1)
    assert.equal(chat.match(/data-testid="chat-browser-button"/g)?.length, 1)
    assert.doesNotMatch(chat, /chat-computer-button|workspace-open-reader|ChatComputerBadge|WorkspaceMemory|Mostrar sidebar/)
  })

  it("the collapsed rail shows the Sira mark and the mark never falls back to the clover, the knot or the atom", () => {
    assert.match(sidebar, /<SiraMark\s+size=\{20\}\s+title="SiraGPT"\s+className=/)
    assert.doesNotMatch(sidebar, /CloverMark|KnotMark|AtomMark/)
  })

  it("rotates sidebar navigation icons with a futuristic orbital effect on hover while respecting reduced motion", () => {
    assert.match(sidebar, /const NAV_ROW =\s*\n\s*"[^"]*\bsidebar-nav-row\b/)
    assert.match(sidebar, /const NAV_ICON = "[^"]*\bsidebar-nav-icon\b/)
    const css = source("app/globals.css")
    assert.match(css, /@keyframes sira-futuristic-orbit/)
    assert.match(css, /\.sidebar-nav-row:hover \.sidebar-nav-icon/)
    assert.match(css, /@media \(prefers-reduced-motion: reduce\)[\s\S]{0,200}\.sidebar-nav-row:hover \.sidebar-nav-icon/)
  })
})

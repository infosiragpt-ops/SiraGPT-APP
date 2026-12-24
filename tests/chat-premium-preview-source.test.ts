import assert from "node:assert/strict"
import { describe, it } from "node:test"
import fs from "node:fs"
import path from "node:path"

const componentPath = path.join(process.cwd(), "components", "chat-interface-enhanced.tsx")
const source = fs.readFileSync(componentPath, "utf8")

describe("premium tool preview source contract", () => {
  it("lets free users open premium preview/configuration tools while normal chat is loading", () => {
    assert.match(
      source,
      /const isMenuDisabled = isLoading \|\| isUploading \|\| isWebSearching \|\| isProcessingGmail \|\| isProcessingGoogleServices;/,
      "baseline should keep regular menu disable logic visible without disabling tools for a running video render"
    )
    assert.match(
      source,
      /const isPremiumPreviewSwitchDisabled = isGeneratingImage \|\| isUploading;/,
      "premium preview tools must use a narrow disabled guard so video config remains selectable during assistant loading and video rendering"
    )

    const premiumMenuStart = source.indexOf("{/* Voz / Audio quick action")
    const premiumMenuEnd = source.indexOf("</DropdownMenuContent>", premiumMenuStart)
    assert.notEqual(premiumMenuStart, -1, "missing premium tools menu start")
    assert.notEqual(premiumMenuEnd, -1, "missing premium tools menu end")

    const premiumMenu = source.slice(premiumMenuStart, premiumMenuEnd)
    for (const label of ["Voz", "Video Generation", "Música"]) {
      assert.match(premiumMenu, new RegExp(label), `missing premium menu label ${label}`)
    }
    assert.doesNotMatch(
      premiumMenu,
      /Genera imágenes con IA/,
      "images are generated automatically from chat without a manual tool item",
    )
    assert.doesNotMatch(
      premiumMenu,
      /Generador de tesis|Vista previa de tesis|<GraduationCap\b/,
      "the unavailable thesis generator must not be shown in the plus menu"
    )

    const previewDisabledCount = (premiumMenu.match(/disabled=\{isPremiumPreviewSwitchDisabled\}/g) || []).length
    assert.equal(previewDisabledCount, 3, "all three remaining premium preview tools should use the narrow preview disabled guard")
    assert.doesNotMatch(
      premiumMenu,
      /disabled=\{[^}]*currentPlan[^}]*FREE|disabled=\{isToolSwitchDisabled\}/,
      "premium preview tools must not be disabled only because the user is FREE or a normal chat response is loading"
    )
  })
})

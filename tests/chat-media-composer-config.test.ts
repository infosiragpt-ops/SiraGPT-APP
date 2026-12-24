import assert from "node:assert/strict"
import { describe, it } from "node:test"

import {
  DEFAULT_VIDEO_MODEL,
  MUSIC_STYLE_OPTIONS,
  MUSIC_STYLE_PROFILES,
  VIDEO_ASPECT_RATIO_OPTIONS,
  VOICE_COMPOSER_PLACEHOLDER,
  VOICE_MODEL_OPTIONS,
  isImageModelEntry,
  isVideoModelEntry,
} from "../lib/chat/media-composer-config"

describe("chat media composer configuration", () => {
  it("publishes complete, unique video aspect-ratio choices", () => {
    assert.equal(new Set(VIDEO_ASPECT_RATIO_OPTIONS.map((option) => option.value)).size, VIDEO_ASPECT_RATIO_OPTIONS.length)
    assert.ok(VIDEO_ASPECT_RATIO_OPTIONS.some((option) => option.value === "auto"))
  })

  it("keeps every guided music style backed by a profile", () => {
    for (const style of MUSIC_STYLE_OPTIONS) {
      assert.equal(MUSIC_STYLE_PROFILES[style].label, style)
      assert.ok(MUSIC_STYLE_PROFILES[style].description.length > 10)
    }
  })

  it("keeps working voice defaults and avoids forcing a video engine", () => {
    assert.deepEqual(VOICE_MODEL_OPTIONS, ["Gemini 2.5 Flash TTS", "ElevenLabs", "Sira Voz"])
    assert.equal(VOICE_COMPOSER_PLACEHOLDER, "Escribe el texto que quieres convertir en voz")
    assert.equal(DEFAULT_VIDEO_MODEL, "")
  })

  it("classifies image and video models deterministically", () => {
    assert.equal(isImageModelEntry({ displayName: "GPT Image 1" }), true)
    assert.equal(isVideoModelEntry({ name: "Sora 2" }), true)
    assert.equal(isImageModelEntry({ type: "text", name: "GPT" }), false)
  })
})

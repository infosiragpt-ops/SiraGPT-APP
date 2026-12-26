---
name: Image generation vs editing provider capability
description: Who draws and who edits in SiraGPT, and which version of a model answers for one that its provider switched off.
---

# Images: one engine

`backend/src/services/media/image-engine.js` is the only door to the image
providers. `canEditImage` says who edits: GPT Image (OpenAI), Gemini image
models (Google) and the OpenRouter models that take a picture. Flux, Recraft
and Grok only draw from words.

- A named model stays on its own API. `VERSIONS` says who answers for one that
  its provider retired (DALL-E, GPT Image 1, Imagen, the previews) or is about
  to (GPT Image 2, 10 February 2027), with the older one behind it.
- `gpt-image-*` rejects `response_format`; Google is called with its own SDK
  (its OpenAI-compatible endpoint only paints squares).

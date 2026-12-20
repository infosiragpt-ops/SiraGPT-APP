import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import {
  MAX_OCR_CANVAS_PIXELS,
  MAX_OCR_CANVAS_SIDE,
  applyAdaptiveThreshold,
  enrichImageFilesWithClientOcr,
  estimateDeskewAngle,
  isWeakOcrText,
  looksLikeTranscriptionRequest,
  pickUpscaleFactor,
  preprocessImageForOcr,
  recognizeImageWithRetry,
  resolveCappedOcrDimensions,
  shouldRetryOcr,
} from "../lib/chat/ocr-preprocess"

describe("chat OCR preprocess helpers", () => {
  it("upscales tiny banners 4× and typical photos 3×", () => {
    assert.equal(pickUpscaleFactor(610, 94), 4)
    assert.equal(pickUpscaleFactor(1600, 900), 3)
  })

  it("caps upscaled canvas dimensions to avoid freezing the main thread on large graphics", () => {
    const banner = resolveCappedOcrDimensions(610, 94, 4)
    assert.ok(banner.width <= MAX_OCR_CANVAS_SIDE && banner.height <= MAX_OCR_CANVAS_SIDE)
    assert.ok(banner.width * banner.height <= MAX_OCR_CANVAS_PIXELS)
    assert.ok(banner.width >= 2000, `expected tiny banner to retain high upscale width, got ${banner.width}`)

    const squarePoster = resolveCappedOcrDimensions(1080, 1080, 4)
    assert.ok(squarePoster.width <= MAX_OCR_CANVAS_SIDE && squarePoster.height <= MAX_OCR_CANVAS_SIDE)
    assert.ok(squarePoster.width * squarePoster.height <= MAX_OCR_CANVAS_PIXELS)
  })

  it("retries when confidence or useful characters are low", () => {
    assert.equal(shouldRetryOcr(40, 20), true)
    assert.equal(shouldRetryOcr(90, 3), true)
    assert.equal(shouldRetryOcr(90, 20), false)
    assert.equal(isWeakOcrText("No text found in image"), true)
    assert.equal(isWeakOcrText("https://mecaelectricperu.com.pe", 88), false)
  })

  it("detects transcription requests and binarizes a contrast strip", () => {
    assert.equal(looksLikeTranscriptionRequest("transcribir"), true)
    assert.equal(looksLikeTranscriptionRequest("qué dice esta captura"), true)
    assert.equal(looksLikeTranscriptionRequest("hola"), false)

    const width = 120
    const height = 40
    const data = new Uint8ClampedArray(width * height)
    for (let y = 0; y < height; y += 1) {
      const ink = y % 8 < 3
      for (let x = 0; x < width; x += 1) {
        data[y * width + x] = ink ? 12 : 244
      }
    }
    applyAdaptiveThreshold({ data, width, height })
    assert.equal(data[2], 0)
    assert.equal(data[width * 5 + 2], 255)
    assert.equal(estimateDeskewAngle({ data, width, height }), 0)
  })

  it("bounds stalled Tesseract OCR with timeoutMs and terminates the worker", async () => {
    let terminated = 0
    const fakeFile = new File(["img"], "turnitin.png", { type: "image/png" })
    const start = Date.now()
    const res = await recognizeImageWithRetry(fakeFile, {
      timeoutMs: 80,
      preprocess: async () => ({ blob: fakeFile, scale: 2 }),
      workerFactory: async () => ({
        recognize: () => new Promise(() => { /* intentionally stalled */ }),
        terminate: async () => { terminated += 1 },
      }),
    })
    const elapsed = Date.now() - start
    assert.equal(res.accepted, false)
    assert.equal(res.text, "")
    assert.equal(terminated, 1)
    assert.ok(elapsed < 1000, `expected bounded OCR timeout, elapsed=${elapsed}ms`)
  })

  it("terminates a late-resolving worker after timeoutMs without calling preprocess or recognize", async () => {
    let terminated = 0
    let preprocessCalls = 0
    let recognizeCalls = 0
    let resolveLateWorker!: (w: {
      recognize: () => Promise<{ data: { text: string; confidence: number } }>
      terminate: () => Promise<void>
    }) => void
    const fakeFile = new File(["img"], "late-worker.png", { type: "image/png" })
    const start = Date.now()
    const res = await recognizeImageWithRetry(fakeFile, {
      timeoutMs: 60,
      preprocess: async () => {
        preprocessCalls += 1
        return { blob: fakeFile, scale: 2 }
      },
      workerFactory: () => new Promise((resolve) => { resolveLateWorker = resolve }),
    })
    const elapsed = Date.now() - start
    assert.equal(res.accepted, false)
    assert.equal(res.text, "")
    assert.ok(elapsed < 1000, `expected bounded timeout while workerFactory pending, elapsed=${elapsed}ms`)
    assert.equal(terminated, 0)

    // Worker finishes initializing AFTER the timeout expired: it must be
    // terminated immediately and never enter preprocess or recognize.
    resolveLateWorker({
      recognize: async () => {
        recognizeCalls += 1
        return { data: { text: "LATE TEXT SHOULD NOT RUN", confidence: 99 } }
      },
      terminate: async () => { terminated += 1 },
    })
    await new Promise((r) => setTimeout(r, 30))
    assert.equal(terminated, 1)
    assert.equal(preprocessCalls, 0)
    assert.equal(recognizeCalls, 0)
  })

  it("bounds delayed async preprocess, aborts/terminates the worker, and never calls recognize after timeoutMs", async () => {
    let terminated = 0
    let recognizeCalls = 0
    let seenSignal: AbortSignal | undefined
    let resolveLatePreprocess!: (val: { blob: Blob; scale: number }) => void
    const fakeFile = new File(["img"], "slow-preprocess.png", { type: "image/png" })
    const start = Date.now()
    const res = await recognizeImageWithRetry(fakeFile, {
      timeoutMs: 60,
      preprocess: (_source, options) => {
        seenSignal = options?.signal
        return new Promise((resolve) => { resolveLatePreprocess = resolve })
      },
      workerFactory: async () => ({
        recognize: async () => {
          recognizeCalls += 1
          return { data: { text: "POST TIMEOUT RECOGNIZE MUST NOT RUN", confidence: 99 } }
        },
        terminate: async () => { terminated += 1 },
      }),
    })
    const elapsed = Date.now() - start
    assert.equal(res.accepted, false)
    assert.equal(res.text, "")
    assert.ok(elapsed < 1000, `expected bounded timeout while preprocess pending, elapsed=${elapsed}ms`)
    assert.equal(seenSignal?.aborted, true)
    assert.equal(terminated, 1)

    // Delayed preprocess eventually resolves after expiry: recognize must not
    // run and terminate must not be called a second time.
    resolveLatePreprocess({ blob: fakeFile, scale: 2 })
    await new Promise((r) => setTimeout(r, 30))
    assert.equal(recognizeCalls, 0)
    assert.equal(terminated, 1)
  })

  it("exercises real loadImageElement and canvasToBlob DOM paths: normal, error, abort, sync throws, and once-only cleanup", async () => {
    type DomHarness = {
      createdUrls: string[]
      revokedUrls: string[]
      canvasCreated: number
      toBlobCalls: number
      lastImg: { onload: (() => void) | null; onerror: (() => void) | null; naturalWidth: number; naturalHeight: number; width: number; height: number } | null
      triggerOnload: () => void
      triggerOnerror: () => void
      triggerToBlob: (blob: Blob | null) => void
      waitForToBlobEntered: (timeoutMs?: number) => Promise<void>
    }

    async function withDomMocks(
      cfg: {
        loadMode?: "immediate-ok" | "immediate-error" | "manual" | "throw-ctor" | "throw-src"
        toBlobMode?: "immediate-ok" | "immediate-null" | "manual" | "throw"
        disableAbortController?: boolean
      },
      run: (h: DomHarness) => Promise<void>,
    ) {
      const origCreate = URL.createObjectURL
      const origRevoke = URL.revokeObjectURL
      const origImage = (globalThis as any).Image
      const origDocument = (globalThis as any).document
      const origAbortController = (globalThis as any).AbortController

      const createdUrls: string[] = []
      const revokedUrls: string[] = []
      let canvasCreated = 0
      let toBlobCalls = 0
      let toBlobEntered = false
      const toBlobEnteredResolvers: Array<() => void> = []
      const activeWaitTimers = new Set<ReturnType<typeof setTimeout>>()
      let lastImg: DomHarness["lastImg"] = null
      let pendingToBlob: ((blob: Blob | null) => void) | null = null

      const signalToBlobEntered = () => {
        toBlobEntered = true
        while (toBlobEnteredResolvers.length > 0) {
          toBlobEnteredResolvers.shift()?.()
        }
      }

      const waitForToBlobEntered = (timeoutMs = 2000): Promise<void> => {
        if (toBlobEntered) return Promise.resolve()
        return new Promise<void>((resolve, reject) => {
          const onEntered = () => {
            clearTimeout(timer)
            activeWaitTimers.delete(timer)
            resolve()
          }
          const timer = setTimeout(() => {
            activeWaitTimers.delete(timer)
            const idx = toBlobEnteredResolvers.indexOf(onEntered)
            if (idx >= 0) toBlobEnteredResolvers.splice(idx, 1)
            reject(new Error(`timed_out_waiting_for_toBlob_${timeoutMs}ms`))
          }, timeoutMs)
          activeWaitTimers.add(timer)
          toBlobEnteredResolvers.push(onEntered)
        })
      }

      URL.createObjectURL = () => {
        const u = `blob:ocr-test-${createdUrls.length + 1}`
        createdUrls.push(u)
        return u
      }
      URL.revokeObjectURL = (u: string) => {
        revokedUrls.push(u)
      }

      ;(globalThis as any).Image = class MockImage {
        naturalWidth = 40
        naturalHeight = 20
        width = 40
        height = 20
        onload: (() => void) | null = null
        onerror: (() => void) | null = null
        constructor() {
          if (cfg.loadMode === "throw-ctor") throw new Error("image_ctor_failed")
          lastImg = this
        }
        set src(_v: string) {
          if (cfg.loadMode === "throw-src") throw new Error("image_src_failed")
          if (cfg.loadMode === "immediate-error") {
            queueMicrotask(() => this.onerror?.())
          } else if (cfg.loadMode !== "manual") {
            queueMicrotask(() => this.onload?.())
          }
        }
      }

      ;(globalThis as any).document = {
        createElement: (tag: string) => {
          if (tag.toLowerCase() !== "canvas") throw new Error(`unexpected tag ${tag}`)
          canvasCreated += 1
          return {
            width: 0,
            height: 0,
            getContext: () => ({
              imageSmoothingEnabled: true,
              drawImage: () => {},
              getImageData: (_x: number, _y: number, w: number, h: number) => ({
                width: w,
                height: h,
                data: new Uint8ClampedArray(w * h * 4).fill(210),
              }),
              putImageData: () => {},
              fillStyle: "",
              fillRect: () => {},
              translate: () => {},
              rotate: () => {},
            }),
            toBlob: (cb: (blob: Blob | null) => void) => {
              toBlobCalls += 1
              if (cfg.toBlobMode === "throw") {
                signalToBlobEntered()
                throw new Error("canvas_toblob_security_error")
              }
              if (cfg.toBlobMode === "manual") {
                pendingToBlob = cb
              } else if (cfg.toBlobMode === "immediate-null") {
                queueMicrotask(() => cb(null))
              } else {
                queueMicrotask(() => cb(new Blob(["ok-png"], { type: "image/png" })))
              }
              signalToBlobEntered()
            },
          }
        },
      }

      if (cfg.disableAbortController) {
        ;(globalThis as any).AbortController = undefined
      }

      const harness: DomHarness = {
        createdUrls,
        revokedUrls,
        get canvasCreated() { return canvasCreated },
        get toBlobCalls() { return toBlobCalls },
        get lastImg() { return lastImg },
        triggerOnload: () => { lastImg?.onload?.() },
        triggerOnerror: () => { lastImg?.onerror?.() },
        triggerToBlob: (blob) => { pendingToBlob?.(blob) },
        waitForToBlobEntered,
      }

      try {
        await run(harness)
      } finally {
        for (const timer of activeWaitTimers) clearTimeout(timer)
        activeWaitTimers.clear()
        toBlobEnteredResolvers.length = 0
        URL.createObjectURL = origCreate
        URL.revokeObjectURL = origRevoke
        ;(globalThis as any).Image = origImage
        ;(globalThis as any).document = origDocument
        ;(globalThis as any).AbortController = origAbortController
      }
    }

    function trackedSignal() {
      const ctrl = new AbortController()
      let added = 0
      let removed = 0
      const origAdd = ctrl.signal.addEventListener.bind(ctrl.signal)
      const origRemove = ctrl.signal.removeEventListener.bind(ctrl.signal)
      ctrl.signal.addEventListener = ((...args: Parameters<AbortSignal["addEventListener"]>) => {
        if (args[0] === "abort") added += 1
        return origAdd(...args)
      }) as AbortSignal["addEventListener"]
      ctrl.signal.removeEventListener = ((...args: Parameters<AbortSignal["removeEventListener"]>) => {
        if (args[0] === "abort") removed += 1
        return origRemove(...args)
      }) as AbortSignal["removeEventListener"]
      return { ctrl, counts: () => ({ added, removed, dangling: added - removed }) }
    }

    // 1. Normal path without abort (both omitted signal and un-aborted tracked signal)
    await withDomMocks({ loadMode: "immediate-ok", toBlobMode: "immediate-ok" }, async (h) => {
      const resNoSig = await preprocessImageForOcr(new Blob(["img"]), { deskew: false, binarize: false })
      assert.equal(resNoSig.blob.type, "image/png")
      assert.equal(h.createdUrls.length, 1)
      assert.deepEqual(h.revokedUrls, h.createdUrls)
      assert.equal(h.lastImg?.onload, null)
      assert.equal(h.lastImg?.onerror, null)

      const t = trackedSignal()
      const resSig = await preprocessImageForOcr(new Blob(["img"]), { deskew: false, binarize: false, signal: t.ctrl.signal })
      assert.equal(resSig.blob.type, "image/png")
      assert.equal(h.createdUrls.length, 2)
      assert.deepEqual(h.revokedUrls, h.createdUrls)
      assert.equal(t.counts().added, 2)
      assert.equal(t.counts().dangling, 0)
    })

    // 2. Error paths without abort: image onerror & canvas.toBlob(null)
    await withDomMocks({ loadMode: "immediate-error" }, async (h) => {
      const t = trackedSignal()
      await assert.rejects(
        preprocessImageForOcr(new Blob(["bad"]), { signal: t.ctrl.signal }),
        /image_load_failed/,
      )
      assert.equal(h.createdUrls.length, 1)
      assert.deepEqual(h.revokedUrls, h.createdUrls)
      assert.equal(h.lastImg?.onload, null)
      assert.equal(h.lastImg?.onerror, null)
      assert.equal(h.canvasCreated, 0)
      assert.equal(t.counts().dangling, 0)
    })

    await withDomMocks({ loadMode: "immediate-ok", toBlobMode: "immediate-null" }, async (h) => {
      const t = trackedSignal()
      await assert.rejects(
        preprocessImageForOcr(new Blob(["img"]), { deskew: false, binarize: false, signal: t.ctrl.signal }),
        /canvas_toblob_failed/,
      )
      assert.equal(h.createdUrls.length, 1)
      assert.deepEqual(h.revokedUrls, h.createdUrls)
      assert.equal(t.counts().dangling, 0)
    })

    // 3. Abort during loadImageElement: revokes once, clears handlers, skips canvas, late onload is no-op
    await withDomMocks({ loadMode: "manual", toBlobMode: "immediate-ok" }, async (h) => {
      const t = trackedSignal()
      const p = preprocessImageForOcr(new Blob(["img"]), { deskew: false, binarize: false, signal: t.ctrl.signal })
      assert.equal(h.createdUrls.length, 1)
      assert.equal(h.revokedUrls.length, 0)
      t.ctrl.abort()
      await assert.rejects(p, /ocr_aborted/)
      assert.deepEqual(h.revokedUrls, h.createdUrls)
      assert.equal(h.lastImg?.onload, null)
      assert.equal(h.lastImg?.onerror, null)
      assert.equal(h.canvasCreated, 0)
      assert.equal(t.counts().dangling, 0)
      // Late events after abort must not double-revoke or allocate canvas
      h.triggerOnload()
      h.triggerOnerror()
      assert.equal(h.revokedUrls.length, 1)
      assert.equal(h.canvasCreated, 0)
    })

    // 4. Abort during canvasToBlob: synchronize on mock toBlob entry (bounded),
    // clean up listener, and verify late toBlob callback is a no-op
    await withDomMocks({ loadMode: "immediate-ok", toBlobMode: "manual" }, async (h) => {
      const t = trackedSignal()
      const p = preprocessImageForOcr(new Blob(["img"]), { deskew: false, binarize: false, signal: t.ctrl.signal })
      await h.waitForToBlobEntered(2000)
      assert.equal(h.toBlobCalls, 1)
      assert.equal(h.canvasCreated, 1)
      assert.equal(h.revokedUrls.length, 1)
      assert.equal(t.counts().dangling, 1)
      t.ctrl.abort()
      await assert.rejects(p, /ocr_aborted/)
      assert.equal(t.counts().dangling, 0)
      h.triggerToBlob(new Blob(["late"], { type: "image/png" }))
      assert.equal(h.revokedUrls.length, 1)
      assert.equal(t.counts().dangling, 0)
    })

    // 5. Synchronous throws: new Image(), img.src = url, and canvas.toBlob()
    await withDomMocks({ loadMode: "throw-ctor" }, async (h) => {
      const t = trackedSignal()
      await assert.rejects(
        preprocessImageForOcr(new Blob(["img"]), { signal: t.ctrl.signal }),
        /image_ctor_failed/,
      )
      assert.equal(h.createdUrls.length, 0)
      assert.equal(h.revokedUrls.length, 0)
      assert.equal(t.counts().dangling, 0)
    })

    await withDomMocks({ loadMode: "throw-src" }, async (h) => {
      const t = trackedSignal()
      await assert.rejects(
        preprocessImageForOcr(new Blob(["img"]), { signal: t.ctrl.signal }),
        /image_src_failed/,
      )
      assert.equal(h.createdUrls.length, 1)
      assert.deepEqual(h.revokedUrls, h.createdUrls)
      assert.equal(h.lastImg?.onload, null)
      assert.equal(h.lastImg?.onerror, null)
      assert.equal(t.counts().dangling, 0)
    })

    await withDomMocks({ loadMode: "immediate-ok", toBlobMode: "throw" }, async (h) => {
      const t = trackedSignal()
      await assert.rejects(
        preprocessImageForOcr(new Blob(["img"]), { deskew: false, binarize: false, signal: t.ctrl.signal }),
        /canvas_toblob_security_error/,
      )
      assert.equal(h.createdUrls.length, 1)
      assert.deepEqual(h.revokedUrls, h.createdUrls)
      assert.equal(t.counts().dangling, 0)
    })

    // 6. Fallback when AbortController is unavailable: timeout still bounds
    // result, terminates worker once, and prevents recognize on late load/toBlob
    await withDomMocks({ loadMode: "manual", toBlobMode: "immediate-ok", disableAbortController: true }, async (h) => {
      let terminated = 0
      let recognizeCalls = 0
      const fakeFile = new File(["img"], "no-abort-controller.png", { type: "image/png" })
      const res = await recognizeImageWithRetry(fakeFile, {
        timeoutMs: 60,
        workerFactory: async () => ({
          recognize: async () => {
            recognizeCalls += 1
            return { data: { text: "SHOULD NOT RUN", confidence: 99 } }
          },
          terminate: async () => { terminated += 1 },
        }),
      })
      assert.equal(res.accepted, false)
      assert.equal(res.text, "")
      assert.equal(terminated, 1)
      // Late onload resolves without AbortController: URL is still revoked once,
      // worker is not double-terminated, and recognize is never invoked.
      h.triggerOnload()
      await new Promise((r) => setTimeout(r, 30))
      assert.equal(h.revokedUrls.length, 1)
      assert.equal(recognizeCalls, 0)
      assert.equal(terminated, 1)
    })
  })

  it("skips duplicate client OCR when tesseract already ran unless forced", async () => {
    let calls = 0
    const fakeFile = new File(["img"], "poster.png", { type: "image/png" })
    const alreadyTried = [{
      file: fakeFile,
      type: "image/png",
      extractedText: "",
      ocr: { confidence: 0, provider: "tesseract.js" },
    }]

    await enrichImageFilesWithClientOcr(alreadyTried, {
      prompt: "mejora esta imagen",
      recognize: async () => {
        calls += 1
        return { text: "hola mundo", confidence: 90, retries: 0, scale: 2, usefulChars: 9, accepted: true }
      },
    })
    assert.equal(calls, 0)

    const forced = await enrichImageFilesWithClientOcr(alreadyTried, {
      prompt: "transcribe esta imagen",
      force: true,
      recognize: async () => {
        calls += 1
        return { text: "hola mundo", confidence: 90, retries: 0, scale: 2, usefulChars: 9, accepted: true }
      },
    })
    assert.equal(calls, 1)
    assert.equal(forced[0].extractedText, "hola mundo")
  })

  it("runs client OCR only inside runContextPipeline after composer clear and optimistic render", () => {
    const chat = fs.readFileSync(
      path.join(process.cwd(), "components/chat-interface-enhanced.tsx"),
      "utf8",
    )
    const filesSnapshotIdx = chat.indexOf("let filesToSend = composerFiles.length")
    const clearIdx = chat.indexOf('if (!queuedSend) { inputRef.current = ""; setInput(""); }', filesSnapshotIdx)
    const pipelineIdx = chat.indexOf("const runContextPipeline = async (pipelineIntent: ChatIntent) => {", clearIdx)
    const ocrCallIdx = chat.indexOf("await enrichImageFilesWithClientOcr(", filesSnapshotIdx)
    assert.ok(filesSnapshotIdx > 0, "expected filesToSend snapshot")
    assert.ok(clearIdx > filesSnapshotIdx, "expected composer clear statement after filesToSend")
    assert.ok(pipelineIdx > clearIdx, "expected runContextPipeline after composer clear")
    assert.ok(ocrCallIdx > pipelineIdx, "client OCR must not block handleSend before composer clear and image-gen routing")
    assert.match(chat, /void recognizeImageWithRetry\(tf\.file,\s*\{\s*timeoutMs:\s*4500\s*\}\)/)
  })

  it("preserves full uploaded image attachment snapshots on optimistic userMessage in handleImageGeneration", () => {
    const chat = fs.readFileSync(
      path.join(process.cwd(), "components/chat-interface-enhanced.tsx"),
      "utf8",
    )
    const calls = [...chat.matchAll(/handleImageGeneration\([^;\n]+\)/g)].map((m) => m[0])
    assert.ok(calls.length >= 3, `expected at least 3 handleImageGeneration calls, got ${calls.length}`)
    for (const call of calls) {
      if (call.includes("collectImageUploadFileIds(filesToSend)")) {
        assert.match(call, /,\s*filesToSend\)/, `upload-bearing handleImageGeneration call must pass filesToSend snapshot: ${call}`)
      }
    }
    const fnStart = chat.indexOf("const handleImageGeneration = async (")
    const fnSlice = chat.slice(fnStart, fnStart + 4200)
    assert.match(fnSlice, /sourceFiles:\s*any\[\]\s*=\s*\[\]/)
    assert.match(fnSlice, /snapshotComposerFilesForMessage\(sourceFiles\)/)
    assert.match(fnSlice, /userAttachmentSnapshot/)
  })
})

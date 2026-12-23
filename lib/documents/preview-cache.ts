import { captureAuthSession, isAuthSessionCurrent, authSessionSignal } from "../authenticated-fetch"

// The key never relies on a mutable display name or the timestamp of a
// File. Two exports can have exactly the same metadata and different data.
type Source = { file?: File | null; id?: string | null; artifactId?: string | null; url?: string | null }
const identities = new WeakMap<object, number>()
let nextIdentity = 0
export function previewIdentity(source: Source): string {
  if (!source.file) {
    if (source.artifactId) return "artifact:" + source.artifactId
    if (source.id && !/^temp/i.test(source.id)) return "id:" + source.id
  }
  const object = source.file ?? source
  if (!identities.has(object)) identities.set(object, ++nextIdentity)
  return "local:" + identities.get(object)
}

// Map insertion order gives O(1) LRU. A transient large read may still
// render, but must not evict all smaller entries or stay in memory.
export class PreviewCache<T> {
  private readonly items = new Map<string, { value: T; bytes: number }>()
  private bytes = 0
  constructor(private readonly maxBytes: number, private readonly maxItems = 50) {}

  get(key: string) {
    const hit = this.items.get(key)
    if (!hit) return
    this.items.delete(key)
    this.items.set(key, hit)
    return hit.value
  }

  delete(key: string) {
    const previous = this.items.get(key)
    if (!previous) return
    this.items.delete(key)
    this.bytes -= previous.bytes
  }

  set(key: string, value: T, bytes: number) {
    this.delete(key)
    if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > this.maxBytes || this.maxItems < 1) return
    while (this.items.size >= this.maxItems || this.bytes + bytes > this.maxBytes) {
      const first = this.items.keys().next()
      if (first.done) break
      this.delete(first.value)
    }
    this.items.set(key, { value, bytes })
    this.bytes += bytes
  }

  clear() {
    this.items.clear()
    this.bytes = 0
  }
}

type Content = { buffer?: ArrayBuffer; text?: string }
const MiB = 1024 * 1024

function createPreviewScope<T>() {
  let auth: ReturnType<typeof captureAuthSession> | undefined = captureAuthSession()
  const epoch = authSessionSignal()
  const controller = new AbortController()
  const { signal } = controller
  const contentCache = new PreviewCache<Content>(32 * MiB)
  const convertedPdfCache = new PreviewCache<T>(32 * MiB, 16)
  const convertedPdfPromiseCache = new Map<string, Promise<T>>()
  const close = () => {
    auth = undefined
    epoch.removeEventListener("abort", close)
    contentCache.clear()
    convertedPdfCache.clear()
    convertedPdfPromiseCache.clear()
    controller.abort()
  }
  epoch.addEventListener("abort", close, { once: true })
  const current = () => auth !== undefined && isAuthSessionCurrent(auth)
  const check = () => {
    if (!current()) close()
    signal.throwIfAborted()
  }
  return { signal, check, current, close, contentCache, convertedPdfCache, convertedPdfPromiseCache }
}

// Each pending task closes over its original scope. Its completion/cleanup
// cannot populate or delete an entry in the replacement session.
export function previewSessions<T>() {
  let active: ReturnType<typeof createPreviewScope<T>> | undefined
  return () => {
    if (!active?.current()) {
      active?.close()
      active = createPreviewScope<T>()
    }
    return active
  }
}

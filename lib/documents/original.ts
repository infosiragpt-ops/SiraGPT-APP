import { authenticatedFetch, captureAuthSession, isAuthSessionCurrent } from "../authenticated-fetch"
import { getSameOriginApiBaseUrl } from "../api-base-url"
import { documentEditReference } from "../document-sandbox-client"
import { MAX_SOURCE_BYTES, WRITE_FORMATS, mime, requireValue } from "./model"
import { checkedVersionResponse } from "./version-error"

export type OriginalSource = Readonly<{ name: string; reference: string }>
export type CopyAction = Readonly<{ label: string; open: (source: OriginalSource) => void }>

/** Only persisted uploads can be converted, on explicit confirmation.
 * An edited artifact must never fall back to its original upload. */
export function legacyTarget(name: string) {
  const ext = /\.(doc|xls|ppt)$/i.exec(name)?.[1]?.toLowerCase()
  if (!ext) return
  return { ext, format: ext + "x", name: name.slice(0, -3) + ext + "x" }
}

type PreviewSource = {
  name: string
  id?: string | null
  artifactId?: string | null
  fileId?: string | null
  ready?: boolean
  status?: string | null
}

// Only the explicitly selected version is eligible. In particular, don't
// derive an ID from a preview URL, its converted PDF or a parent upload.
export function originalSource(input: PreviewSource): OriginalSource | undefined {
  const { name, status } = input
  if (input.ready === false || /^(?:uploading|failed)$/i.test(status || "")) return
  if (typeof name !== "string" || name.length > 255 || /[\\/\x00-\x1f\u202a-\u202e\u2066-\u2069]/.test(name)) return
  const legacy = legacyTarget(name)
  if (!legacy && (!name.includes(".") || !WRITE_FORMATS.some(ext => name.toLowerCase().endsWith("." + ext)))) return
  if (input.artifactId != null && (typeof input.artifactId !== "string" || !input.artifactId.trim())) return
  const reference = documentEditReference(input)
  if (!reference || /^temp(?:[-_]|$)/i.test(reference) ||
    !/^(?:artifact:[a-f0-9]{6,40}|[\w-]{1,128})$/.test(reference)) return
  if (legacy && reference.startsWith("artifact:")) return
  return { name, reference }
}

export async function originalFile(source: OriginalSource, signal: AbortSignal, request: typeof fetch = authenticatedFetch) {
  requireValue(!legacyTarget(source.name), "unsupported")
  return readCopy(source, signal, request)
}

export async function convertAttachment(source: OriginalSource, signal: AbortSignal, request: typeof fetch = authenticatedFetch) {
  const target = legacyTarget(source.name)
  requireValue(target, "unsupported")
  return readCopy(source, signal, request, target)
}

async function readCopy(source: OriginalSource, signal: AbortSignal, request: typeof fetch, conversion?: ReturnType<typeof legacyTarget>) {
  const { reference } = source
  const name = conversion?.name ?? source.name
  requireValue(originalSource({ name: source.name, id: reference })?.reference === reference, "unsupported")
  const path = conversion ? "/files/" + reference + "/editable-copy"
    : reference.startsWith("artifact:") ? "/agent/artifact/" + reference.slice(9)
    : "/files/" + reference + "/original"
  const auth = captureAuthSession()
  signal.throwIfAborted()
  const response = await request(getSameOriginApiBaseUrl() + path, {
    method: conversion ? "POST" : "GET", credentials: "include", cache: "no-store", redirect: "error", signal,
    ...(conversion ? { headers: { "x-sira-office-copy": conversion.ext } } : {}),
  })
  if (!response.ok && reference.startsWith("artifact:") && isAuthSessionCurrent(auth)) {
    await checkedVersionResponse(response, getSameOriginApiBaseUrl() + path, signal)
  }
  const reader = response.body?.getReader()
  const cancel = () => { void reader?.cancel().catch(() => {}) }
  signal.addEventListener("abort", cancel, { once: true })
  let complete = false
  try {
    signal.throwIfAborted()
    requireValue(response.status !== 413, "limit")
    if (conversion) {
      requireValue(![415, 422].includes(response.status), "conversionInvalid")
      requireValue(response.status !== 429, "conversionBusy")
      requireValue(![503, 504].includes(response.status), "conversionUnavailable")
    }
    requireValue(reader && response.status === 200 && !response.redirected &&
      !response.headers.has("content-range") && isAuthSessionCurrent(auth), "sourceUnavailable")
    const type = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase()
    const extension = name.slice(name.lastIndexOf(".") + 1).toLowerCase()
    if (conversion) requireValue(type === mime(conversion.format), "conversionInvalid")
    requireValue(type !== "text/html" || ["htm", "html"].includes(extension), "sourceUnavailable")
    // Fetch decompresses response bodies. A compressed Content-Length is
    // not a count of decoded bytes. Always enforce the live byte ceiling.
    const declared = response.headers.get("content-length")
    const encoded = response.headers.get("content-encoding")
    const length = declared === null || (encoded && encoded !== "identity") ? undefined : Number(declared)
    if (length !== undefined) {
      requireValue(Number.isSafeInteger(length) && length > 0, "sourceUnavailable")
      requireValue(length <= MAX_SOURCE_BYTES, "limit")
    }
    const chunks: Uint8Array<ArrayBuffer>[] = []
    let total = 0
    for (;;) {
      signal.throwIfAborted()
      const { value, done }: ReadableStreamReadResult<Uint8Array> = await reader.read()
      if (done) break
      requireValue((total += value.byteLength) <= MAX_SOURCE_BYTES, "limit")
      if (value.byteLength) chunks.push(new Uint8Array(value))
    }
    complete = true
    signal.throwIfAborted()
    requireValue(total > 0 && (length === undefined || length === total) && isAuthSessionCurrent(auth), "sourceUnavailable")
    return new File(chunks, name, { type: mime(extension) })
  } finally {
    signal.removeEventListener("abort", cancel)
    if (!complete) cancel()
    reader?.releaseLock()
  }
}

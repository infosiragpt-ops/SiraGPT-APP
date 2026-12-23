import { getNormalizedApiBaseUrl, getSameOriginApiBaseUrl } from "./api-base-url"
import {
  authenticatedFetch, authSessionSignal, captureAuthSession, createAuthenticatedFetch,
  isAuthSessionCurrent, isTrustedSiraApiUrl,
} from "./authenticated-fetch"

const DEFAULT_BACKEND_ASSET_BASE_URL = "http://localhost:5000";

function stripApiSuffix(value: string) {
  return value.replace(/\/+$/, "").replace(/\/api$/i, "");
}

function getBrowserOrigin() {
  if (typeof window === "undefined") return "";
  return window.location?.origin || "";
}

function getRuntimeAssetBaseUrl() {
  const configured =
    process.env.NEXT_PUBLIC_IMAGE_URL ||
    process.env.NEXT_PUBLIC_API_URL ||
    "";
  return configured || getBrowserOrigin() || DEFAULT_BACKEND_ASSET_BASE_URL;
}

function hasRuntimeAssetBase(baseUrl?: string | null) {
  return Boolean(
    (typeof baseUrl === "string" && baseUrl.trim()) ||
    process.env.NEXT_PUBLIC_IMAGE_URL ||
    process.env.NEXT_PUBLIC_API_URL ||
    getBrowserOrigin(),
  );
}

function cleanBaseUrl(baseUrl?: string | null) {
  return stripApiSuffix(String(baseUrl || getRuntimeAssetBaseUrl()));
}

function looksLikeBase64Image(value: string) {
  if (value.length < 120) return false;
  return /^[A-Za-z0-9+/=\s]+$/.test(value);
}

export function resolveBackendAssetUrl(pathOrUrl: unknown, baseUrl?: string | null) {
  const raw = String(pathOrUrl || "").trim();
  if (!raw) return "";
  if (/^(https?:|data:|blob:)/i.test(raw)) return raw;

  const base = cleanBaseUrl(baseUrl);
  return `${base}${raw.startsWith("/") ? "" : "/"}${raw}`;
}

/**
 * Rewrite the origin of an absolute URL that points at `/uploads/*`
 * so the browser fetches from the frontend-known backend host
 * (`baseUrl` / NEXT_PUBLIC_IMAGE_URL) instead of whatever BASE_URL
 * the backend baked in. Critical for production deploys where
 * BASE_URL on the server is internal-only or where mixed-content
 * blocks an http:// absolute on an https:// page. Pass-through for
 * data:, blob:, and non-/uploads URLs.
 */
export function normalizeBackendAssetUrl(url: unknown, baseUrl?: string | null) {
  const raw = String(url || "").trim();
  if (!raw) return "";
  if (/^(data:|blob:)/i.test(raw)) return raw;
  // The rewrite only fires when the caller explicitly hands us a
  // baseUrl. Without it we don't know where the frontend thinks the
  // backend lives, so silently bouncing to the localhost default
  // would risk pointing the browser at the user's own machine.
  const explicitBase = hasRuntimeAssetBase(baseUrl);
  if (/^https?:/i.test(raw)) {
    if (!explicitBase) return raw;
    const base = cleanBaseUrl(baseUrl);
    try {
      const parsed = new URL(raw);
      if (parsed.pathname.startsWith("/uploads/")) {
        return `${base}${parsed.pathname}${parsed.search || ""}`;
      }
    } catch {
      /* malformed URL — fall through and let the caller surface it */
    }
    return raw;
  }
  // Relative path: keep the legacy "fall back to the local default
  // when no base is given" behaviour — every other call site relies
  // on it to render images against http://localhost:5000 in dev.
  const base = cleanBaseUrl(baseUrl);
  return `${base}${raw.startsWith("/") ? "" : "/"}${raw}`;
}

export function resolveImageAttachmentUrl(file: any, baseUrl?: string | null) {
  const raw = String(
    file?.imageUrl ||
    file?.preview ||
    file?.objectUrl ||
    file?.url ||
    file?.thumbnailUrl ||
    file?.base64 ||
    "",
  ).trim();

  if (raw) {
    if (/^(https?:|data:image|blob:)/i.test(raw)) return raw;
    if (raw.startsWith("/uploads") || raw.startsWith("/api/images")) {
      return resolveBackendAssetUrl(raw, baseUrl);
    }
    if (looksLikeBase64Image(raw)) {
      return `data:${file?.mimeType || file?.type || "image/jpeg"};base64,${raw.replace(/\s/g, "")}`;
    }
    return resolveBackendAssetUrl(raw, baseUrl);
  }

  if (file?.path) {
    const normalizedPath = String(file.path).replace(/\\/g, "/");
    const relativePath = normalizedPath.split("uploads/")[1];
    if (relativePath) {
      return resolveBackendAssetUrl(`/uploads/${relativePath}`, baseUrl);
    }
  }

  return "";
}

/**
 * Ordered, de-duplicated sources for an image attachment. The composer's local
 * preview (blob:/data:) comes first so a just-sent image paints instantly; the
 * server copy (/uploads/…, served from disk or R2) follows so a revoked blob or
 * a stale storage path still renders instead of a grey placeholder (prod
 * 2026-09-26: the bubble of a (a+b)² screenshot stayed grey after its turn).
 */
export function resolveImageAttachmentCandidates(file: any, baseUrl?: string | null): string[] {
  const out: string[] = [];
  const push = (value: unknown) => {
    const url = String(value || "").trim();
    if (url && !out.includes(url)) out.push(url);
  };
  push(resolveImageAttachmentUrl(file, baseUrl));
  for (const key of ["url", "imageUrl", "thumbnailUrl"]) {
    const raw = String(file?.[key] || "").trim();
    if (raw && !/^(blob:|data:)/i.test(raw)) push(resolveImageAttachmentUrl({ url: raw }, baseUrl));
  }
  if (file?.path) {
    const relativePath = String(file.path).replace(/\\/g, "/").split("uploads/")[1];
    if (relativePath) push(resolveBackendAssetUrl(`/uploads/${relativePath}`, baseUrl));
  }
  return out;
}

/**
 * @deprecated Session JWTs must never be copied into URLs. Same-origin upload
 * requests authenticate with the HttpOnly cookie. A caller that cannot use
 * that cookie must request a path-scoped capability from
 * POST /api/files/media-token and use the URL returned by that endpoint.
 */
export function appendUploadAuthToken(url: unknown, _token?: string | null) {
  return String(url || "").trim();
}


function parseDownloadTarget(value: string): URL {
  const raw = value.trim()
  if (!raw || /[\x00-\x1f]/.test(raw)) throw new Error("invalid_download")
  const url = new URL(raw, getBrowserOrigin() || DEFAULT_BACKEND_ASSET_BASE_URL)
  if (!["https:", "http:", "data:", "blob:"].includes(url.protocol) || url.username || url.password) {
    throw new Error("invalid_download")
  }
  return url
}

function signedObject(url: URL) {
  return url.protocol === "https:" && url.searchParams.has("X-Amz-Signature") &&
    url.searchParams.has("X-Amz-Date") && url.searchParams.has("X-Amz-Expires")
}

export async function refreshPresignedUrl(url: string): Promise<string | null> {
  try {
    const raw = parseDownloadTarget(url)
    if (!signedObject(raw)) return null
    const session = captureAuthSession()
    const base = getSameOriginApiBaseUrl()
    const res = await authenticatedFetch(`${base}/artifacts/re-presign`, {
      method: "POST", signal: authSessionSignal(), redirect: "error", cache: "no-store",
      headers: { "Content-Type": "application/json" },
      // Never forward a storage credential to the application or its request logs.
      body: JSON.stringify({ url: raw.origin + raw.pathname }),
    })
    if (!res.ok) return null
    const body = await res.json().catch(() => null) as { url?: unknown } | null
    const next = typeof body?.url === "string" ? parseDownloadTarget(body.url) : null
    // A renewal may rotate the signed query but cannot silently switch the
    // object being downloaded or turn an external GET into a private API call.
    if (!isAuthSessionCurrent(session) || !next || !signedObject(next) || next.hash ||
      next.origin !== raw.origin || next.pathname !== raw.pathname) return null
    return next.href
  } catch {
    return null
  }
}

function fetchDownloadAsset(url: URL, signal: AbortSignal): Promise<Response> {
  signal.throwIfAborted()
  if (url.protocol === "https:" || url.protocol === "http:") {
    const apiBase = process.env.NEXT_PUBLIC_API_URL ? getNormalizedApiBaseUrl() : getSameOriginApiBaseUrl()
    const apiOrigin = new URL(apiBase, getBrowserOrigin() || DEFAULT_BACKEND_ASSET_BASE_URL).origin
    const privateOptions = { signal, cache: "no-store", redirect: "error" } as const
    if (!signedObject(url) && isTrustedSiraApiUrl(url, apiBase)) {
      return authenticatedFetch(url.href, privateOptions)
    }
    if (!signedObject(url) && url.pathname.startsWith("/uploads/") &&
      (url.origin === getBrowserOrigin() || url.origin === apiOrigin)) {
      const readUpload = createAuthenticatedFetch({ apiBaseUrl: url.origin })
      return readUpload(url.href, privateOptions)
    }
  }
  // Public links and storage capabilities must work with no session headers,
  // even when a caller used to supply its own Authorization header.
  return fetch(url.href, { signal, credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store", redirect: signedObject(url) ? "error" : "follow" })
}

export async function fetchWithPresignRetry(url: string): Promise<Response> {
  const session = captureAuthSession()
  const signal = authSessionSignal()
  const check = (res: Response) => {
    if (isAuthSessionCurrent(session)) return res
    void res.body?.cancel().catch(() => {})
    throw new DOMException("Session changed", "AbortError")
  }
  const target = parseDownloadTarget(url)
  const first = check(await fetchDownloadAsset(target, signal))
  if (first.ok || !signedObject(target) || (first.status !== 403 && !isExpiredPresignUrl(url))) return first
  const next = await refreshPresignedUrl(target.href)
  check(first)
  if (!next || next === target.href) return first
  void first.body?.cancel().catch(() => {})
  return check(await fetchDownloadAsset(parseDownloadTarget(next), signal))
}

export function isExpiredPresignUrl(url: unknown, nowMs = Date.now()): boolean {
  const raw = String(url || "").trim()
  if (!raw || !/^https?:/i.test(raw)) return false
  try {
    const parsed = new URL(raw)
    const amzDate = parsed.searchParams.get("X-Amz-Date")
    const expires = Number(parsed.searchParams.get("X-Amz-Expires") || parsed.searchParams.get("Expires") || 0)
    if (amzDate && expires > 0 && /^\d{8}T\d{6}Z$/.test(amzDate)) {
      const y = Number(amzDate.slice(0, 4))
      const mo = Number(amzDate.slice(4, 6)) - 1
      const d = Number(amzDate.slice(6, 8))
      const h = Number(amzDate.slice(9, 11))
      const mi = Number(amzDate.slice(11, 13))
      const s = Number(amzDate.slice(13, 15))
      const started = Date.UTC(y, mo, d, h, mi, s)
      return nowMs > started + expires * 1000
    }
  } catch { /* ignore */ }
  return false
}

import { type ClassValue, clsx } from "clsx"
import { twMerge } from "tailwind-merge"
import { authSessionSignal, captureAuthSession, isAuthSessionCurrent } from "./authenticated-fetch"
import { checkedVersionResponse, isVersionAsset } from "./documents/version-error"
import { DocumentProblem } from "./documents/model"
import { writeText as copyTextSafe } from "@/lib/native/clipboard"

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

export function formatDate(date: Date): string {
  return new Intl.DateTimeFormat("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
  }).format(date)
}

export function formatTime(date: Date): string {
  return new Intl.DateTimeFormat("en-US", {
    hour: "2-digit",
    minute: "2-digit",
  }).format(date)
}

export function formatCurrency(amount: number, currency = "USD"): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
  }).format(amount)
}

export function formatNumber(number: number): string {
  return new Intl.NumberFormat("en-US").format(number)
}

export function truncateText(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text
  return text.slice(0, maxLength) + "..."
}

export function generateId(): string {
  return Math.random().toString(36).substr(2, 9)
}

export function debounce<T extends (...args: any[]) => any>(func: T, wait: number): (...args: Parameters<T>) => void {
  let timeout: NodeJS.Timeout
  return (...args: Parameters<T>) => {
    clearTimeout(timeout)
    timeout = setTimeout(() => func(...args), wait)
  }
}

export function throttle<T extends (...args: any[]) => any>(func: T, limit: number): (...args: Parameters<T>) => void {
  let inThrottle: boolean
  return (...args: Parameters<T>) => {
    if (!inThrottle) {
      func(...args)
      inThrottle = true
      setTimeout(() => (inThrottle = false), limit)
    }
  }
}

export function isValidEmail(email: string): boolean {
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
  return emailRegex.test(email)
}

export function isValidPassword(password: string): boolean {
  return password.length >= 6
}

export function getInitials(name: string): string {
  return name
    .split(" ")
    .map((n) => n[0])
    .join("")
    .toUpperCase()
    .slice(0, 2)
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export function copyToClipboard(text: string): Promise<boolean> {
  return copyTextSafe(text).then((r) => r.ok)
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const link = document.createElement("a")
  link.href = url
  link.download = filename
  link.rel = "noopener"
  link.style.display = "none"
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  window.setTimeout(() => URL.revokeObjectURL(url), 1500)
}

export function dataUrlToBlob(dataUrl: string): Blob {
  const match = /^data:([^;,]*)(;base64)?,(.*)$/i.exec(dataUrl)
  if (!match) throw new Error("Invalid data URL")

  const mimeType = match[1] || "application/octet-stream"
  const isBase64 = Boolean(match[2])
  const payload = match[3] || ""

  if (!isBase64) {
    return new Blob([decodeURIComponent(payload)], { type: mimeType })
  }

  const binary = atob(payload)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i)
  }
  return new Blob([bytes], { type: mimeType })
}

export function downloadHref(href: string, filename: string): void {
  const link = document.createElement("a")
  link.href = href
  link.download = filename
  link.target = "_blank"
  link.rel = "noopener"
  link.style.display = "none"
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
}

export async function downloadUrlAsFile(href: string, filename: string): Promise<void> {
  const session = captureAuthSession()
  const { fetchWithPresignRetry } = await import("./attachment-url")
  if (!isAuthSessionCurrent(session)) throw new DOMException("Session changed", "AbortError")
  const signal = authSessionSignal()
  const response = await checkedVersionResponse(await fetchWithPresignRetry(href), href, signal)
  if (response.status !== 200 || response.headers.has("content-range")) {
    void response.body?.cancel().catch(() => {})
    throw new Error(`download_failed_${response.status}`)
  }
  const blob = await response.blob()
  if (!isAuthSessionCurrent(session)) throw new DOMException("Session changed", "AbortError")
  if (/\.(?:docx?|xlsx?|pptx?|od[pts]|epub|pdf|z?sav)$/i.test(filename) &&
      isVersionAsset(href) && !/\/preview\.(?:pdf|data)$/i.test(href.split(/[?#]/, 1)[0])) {
    // A compressed Content-Length describes the transfer, not the decoded blob.
    const encoding = response.headers.get("content-encoding")?.trim().toLowerCase()
    const length = response.headers.get("content-length")
    const comparable = (!encoding || encoding === "identity") && !response.headers.has("transfer-encoding")
    if (!blob.size || (comparable && length !== null && /^\d+$/.test(length) && Number(length) !== blob.size)) {
      throw new DocumentProblem("versionInvalid")
    }
  }
  downloadBlob(blob, filename)
}

export function downloadFile(data: string, filename: string, type = "text/plain"): void {
  downloadBlob(new Blob([data], { type }), filename)
}

export function getRandomColor(): string {
  const colors = [
    "#FF6B6B",
    "#4ECDC4",
    "#45B7D1",
    "#96CEB4",
    "#FFEAA7",
    "#DDA0DD",
    "#98D8C8",
    "#F7DC6F",
    "#BB8FCE",
    "#85C1E9",
  ]
  return colors[Math.floor(Math.random() * colors.length)]
}

export function calculateReadingTime(text: string): number {
  const wordsPerMinute = 200
  const words = text.split(/\s+/).length
  return Math.ceil(words / wordsPerMinute)
}

export function sanitizeHtml(html: string): string {
  const div = document.createElement("div")
  div.textContent = html
  return div.innerHTML
}

export function parseJwt(token: string): any {
  try {
    const base64Url = token.split(".")[1]
    const base64 = base64Url.replace(/-/g, "+").replace(/_/g, "/")
    const jsonPayload = decodeURIComponent(
      atob(base64)
        .split("")
        .map((c) => "%" + ("00" + c.charCodeAt(0).toString(16)).slice(-2))
        .join(""),
    )
    return JSON.parse(jsonPayload)
  } catch (error) {
    return null
  }
}

export function isTokenExpired(token: string): boolean {
  const payload = parseJwt(token)
  if (!payload || !payload.exp) return true
  return Date.now() >= payload.exp * 1000
}

export function getFileExtension(filename: string): string {
  return filename.slice(((filename.lastIndexOf(".") - 1) >>> 0) + 2)
}

export function formatFileSize(bytes: number): string {
  if (bytes === 0) return "0 Bytes"
  const k = 1024
  const sizes = ["Bytes", "KB", "MB", "GB", "TB"]
  const i = Math.floor(Math.log(bytes) / Math.log(k))
  return Number.parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + " " + sizes[i]
}

export function generateSlug(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\w ]+/g, "")
    .replace(/ +/g, "-")
}

export function capitalizeFirst(str: string): string {
  return str.charAt(0).toUpperCase() + str.slice(1)
}

export function camelToKebab(str: string): string {
  return str.replace(/([a-z0-9]|(?=[A-Z]))([A-Z])/g, "$1-$2").toLowerCase()
}

export function kebabToCamel(str: string): string {
  return str.replace(/-([a-z])/g, (g) => g[1].toUpperCase())
}

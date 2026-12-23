import { normalizeChatInput } from "../chat-input-normalize"
import { redactSecretsForLogs } from "../code-secrets"

/** A second line of defense in addition to the visible, literal preview. */
export function containsSensitiveText(text: string) {
  return redactSecretsForLogs(text) !== text ||
    /AKIA[A-Z0-9]{16}|-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/.test(text)
}

export function stableExcerptText(text: string) {
  return !/[\u202A-\u202E\u2066-\u2069\ud800-\udfff]/u.test(text) &&
    normalizeChatInput(text).value === text
}

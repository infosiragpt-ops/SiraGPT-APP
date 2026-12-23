// One-way restriction while this account's preference is loading, disabled
// or awaiting confirmation. No settings, account identifiers or credentials
// are shared between the provider and the streaming client.
const restricted = new WeakSet<AbortSignal>()

export function restrictAutomaticMemory(session: AbortSignal) {
  restricted.add(session)
  return () => { restricted.delete(session) }
}

export function automaticMemoryRestricted(session: AbortSignal) {
  return restricted.has(session)
}

import type { ChipActivity, ChipMemoryMeta } from "@/components/SourcesChip"
import type { Message } from "@/lib/chat-context-integrated"
import { researchMetadata } from "./academic-history"
import { researchReferences } from "./research-links"

// Both the message chip and its panel must consult the same live or
// persisted references after a refresh, edit or server ID assignment.
export function extractWebSources(message: Message) {
  const metadata = researchMetadata(message)
  let sources = Array.isArray(message.sources) ? message.sources : []
  if (!sources.length && Array.isArray(metadata.webSources)) sources = metadata.webSources
  if (!sources.length && (metadata.kind === "research" || metadata.source === "agentic-search")) sources = researchReferences(metadata.selectedSources)
  const activity = message.searchActivity || metadata.webSearchMeta as ChipActivity || null
  return { sources, activity }
}

export function extractMemory(message: Message) {
  const metadata = researchMetadata(message)
  let memory = Array.isArray(message.memory) ? message.memory : []
  if (!memory.length && Array.isArray(metadata.memory)) memory = metadata.memory
  const memoryMeta = message.memoryMeta || metadata.memoryMeta as ChipMemoryMeta || null
  return { memory, memoryMeta }
}

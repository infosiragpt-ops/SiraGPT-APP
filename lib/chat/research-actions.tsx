"use client"

import { createContext } from "react"
import type { ResearchArtifactRequest } from "../research-artifacts"

/** A portal inherits this conversation's actions. Other tabs and global DOM
 * events cannot start a generation in whichever chat happens to be open. */
export const ResearchActions = createContext<{
  scope: string
  followUp: (prompt: string) => boolean
  create: (request: ResearchArtifactRequest) => boolean
} | null>(null)

export function isConfirmedAgentStopReason(reason: unknown): boolean
export function isFailedAgentStopReason(reason: unknown): boolean
export function statusForAgentStopReason(reason: unknown): "completed" | "failed" | "cancelled"
export function canRecoverAgentStopReason(reason: unknown): boolean

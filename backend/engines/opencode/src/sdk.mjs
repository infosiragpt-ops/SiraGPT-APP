// Everything SiraGPT uses of the pinned @opencode/sdk, in ONE module graph: the bundle must not hold two copies
// of a class the engine compares by identity.
//
// The first two are internal files (missing from the package's "exports"). They are the only way to place a
// session in a remote workspace from the Promise API, and the reason the version is pinned exactly.
export { PromiseSdk } from '../node_modules/@opencode/sdk/dist/internal/promise.js'
export { toEffectWorkspaceProvider } from '../node_modules/@opencode/sdk/dist/internal/environment/promise.js'
export { EnvironmentDriver, WorkspaceProvider } from '@opencode/sdk/environment'
export { WorkspaceProvider as CoreWorkspaceProvider } from '@opencode/core/workspace/provider'
export { InstructionDiscovery } from '@opencode/core/instruction-discovery'
export { Environment } from '@opencode/schema/environment'
export { Location } from '@opencode/schema/location'
export { AbsolutePath } from '@opencode/schema/schema'
export { Plugin } from '@opencode/plugin'
export { Effect } from 'effect'

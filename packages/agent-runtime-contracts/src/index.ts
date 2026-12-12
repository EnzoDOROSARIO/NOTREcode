/**
 * The external agent runtime contract: what a CLI-backed agent's turn is, which operations compose it, and the protocol
 * port a provider fills. Depends on `@notrecode/kernel`, `@notrecode/runtime-contracts` and `effect` only, so AI accounts,
 * the built-in registry and tests import it without loading `@notrecode/agent-runtimes` and its five CLIs.
 */
export * from './contracts.ts'
export * from './notifications.ts'
export * from './protocols.ts'
export { codexStateStoreHint } from './codex-state-store.ts'
export { harnessProcesses } from './harness-processes.ts'
export { harnessVersionTargets } from './version-targets.ts'

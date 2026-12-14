import type { Exposure } from '@notrecode/runtime-contracts/exposure'

/** The harness catalog’s codemode rows, moved next to the plugin that owns them (composition wave 6c). */
export const entries: ReadonlyArray<Exposure> = [
  { _tag: 'Internal', operation: 'codemode.run', reason: 'codemode agent tool: runs agent-written TypeScript in a sandbox' },

  { _tag: 'Internal', operation: 'codemode.api', reason: 'codemode agent tool: the typed API codemode.run scripts call' },
]

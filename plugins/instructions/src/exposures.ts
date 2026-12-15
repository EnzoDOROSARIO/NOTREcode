import type { Exposure } from '@notrecode/runtime-contracts/exposure'

/** The harness catalog’s instructions rows, moved next to the plugin that owns them (composition wave 6c). */
export const entries: ReadonlyArray<Exposure> = [
  { _tag: 'Tool', operation: 'instructions.list' },

  { _tag: 'Tool', operation: 'instructions.resolve' },
]

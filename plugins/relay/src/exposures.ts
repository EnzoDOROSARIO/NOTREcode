import type { Exposure } from '@notrecode/runtime-contracts/exposure'

/** The harness catalog’s relay rows, moved next to the plugin that owns them (composition wave 6c). */
export const entries: ReadonlyArray<Exposure> = [
  { _tag: 'Internal', operation: 'relay.serve', reason: 'stream the server profile holds for the relay connection; relay.status is the exposed read' },
]

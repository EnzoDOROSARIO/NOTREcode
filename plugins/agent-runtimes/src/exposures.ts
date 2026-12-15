import type { Exposure } from '@notrecode/runtime-contracts/exposure'

/** The harness catalog's agent-runtimes rows, moved next to the plugin that owns them (composition wave 6c). */
export const entries: ReadonlyArray<Exposure> = [
  {
    _tag: 'Internal',
    operation: 'agent.external.account',
    reason: 'agent runtimes report the account of a wrapped official CLI; accounts.status is the exposed read',
  },

  { _tag: 'Tool', operation: 'agent.external.sessions.unposted' },

  { _tag: 'Tool', operation: 'agent.external.sessions.wake' },
]

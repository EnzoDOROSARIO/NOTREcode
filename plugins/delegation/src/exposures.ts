import type { Exposure } from '@notrecode/runtime-contracts/exposure'

/** The harness catalog’s delegation rows, moved next to the plugin that owns them (composition wave 6c). */
export const entries: ReadonlyArray<Exposure> = [
  {
    _tag: 'Tool',
    operation: 'delegation.activity',
    render: {
      _tag: 'Table',
      columns: [
        { label: 'SUBAGENT', value: '{title|brief:40}' },
        { label: 'MODEL', value: '{model}' },
        { label: 'TOOLS', value: '{toolCalls}' },
        { label: 'LATEST', value: '{lastMessage|brief:60}' },
      ],
      empty: 'no subagent of this thread is working',
    },
  },

  {
    _tag: 'Tool',
    operation: 'delegation.turnChildren',
    render: {
      _tag: 'Table',
      columns: [
        { label: 'STATE', value: '{state}' },
        { label: 'SOURCE', value: '{source}' },
        { label: 'TASK', value: '{task|brief:50}' },
        { label: 'RESULT', value: '{result|brief:60}' },
      ],
      empty: 'this turn started no subagent',
    },
  },

  { _tag: 'Internal', operation: 'delegation.report', reason: 'the trigger agent.delegate creates calls it to wake the coordinator' },
]

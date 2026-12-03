import { whenLoaded } from '@maocode/kernel'
import { exposeTools } from '@maocode/mcp/contracts'
import { agentsEnable, agentsEvents, agentsRemove, agentsSave, agentsThreads } from './contracts.ts'

/**
 * The directory on every channel: agent tools, MCP tools and `mao agents save|remove|enable|threads|events`. Removing is
 * destructive (it takes `confirm: true`); the reads render one line per row.
 */
export const exposures = whenLoaded(
  exposeTools({
    name: 'agents',
    entries: [
      { _tag: 'Tool', operation: agentsSave.id, render: { _tag: 'Text', lines: ['saved @{handle}'] } },
      { _tag: 'Tool', operation: agentsEnable.id, cli: { positional: ['handle'] }, render: { _tag: 'Text', lines: ['@{handle}\tenabled {enabled}'] } },
      {
        _tag: 'Tool',
        operation: agentsRemove.id,
        destructive: true,
        cli: { positional: ['handle'] },
        render: { _tag: 'Text', lines: ['removed @{handle}'] },
      },
      {
        _tag: 'Tool',
        operation: agentsThreads.id,
        cli: { positional: ['handle'] },
        render: { _tag: 'Text', lines: ['@{handle}\t{total} threads', { each: 'threads', lines: ['{threadId}\t{title}'], empty: 'no threads yet' }] },
      },
      {
        _tag: 'Tool',
        operation: agentsEvents.id,
        cli: { positional: ['handle'] },
        render: { _tag: 'Text', lines: [{ each: 'events', lines: ['{kind}\t{detail}'], empty: 'no history yet' }] },
      },
    ],
  }),
)

import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { exposeTools } from '@notrecode/runtime-contracts/exposure'
import { agentsEnable, agentsEvents, agentsRemove, agentsSave, agentsTemplates, agentsThreads } from './contracts.ts'

/**
 * The directory on every channel: agent tools, MCP tools and `notre agents save|remove|enable|threads|events|templates`. Removing is
 * destructive (it takes `confirm: true`); the reads render one line per row.
 */
export const exposures = whenLoaded(
  exposeTools({
    name: 'agents',
    entries: [
      { _tag: 'Tool', operation: agentsSave.id, render: { _tag: 'Text', lines: ['saved @{handle}'] } },
      {
        _tag: 'Tool',
        operation: agentsTemplates.id,
        render: {
          _tag: 'Text',
          lines: [
            {
              each: '',
              lines: ['{id}\t{preset}\t{reasoningEffort}\tready {ready}', { each: 'routes', lines: ['  {state}\t{model}{slot}[[ @ {account}]]\t{reason}'] }],
              empty: 'no templates',
            },
          ],
        },
      },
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

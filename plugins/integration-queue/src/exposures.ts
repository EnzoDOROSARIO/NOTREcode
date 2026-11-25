import { exposeTools } from '@maocode/mcp/contracts'
import { integrationsCancel, integrationsEnqueue, integrationsList, integrationsWatch } from './contracts.ts'

const entryLine = '{id|head:8}\t{status}\t{thread}\t{target}[[\t{note|firstLine|head:80}]]'

/** The four operations on every channel: agent tool, MCP tool, generated `mao integrations …` command, palette action. */
export const exposures = exposeTools({
  name: 'integration-queue',
  entries: [
    {
      _tag: 'Tool',
      operation: integrationsEnqueue.id,
      cli: { positional: ['thread'] },
      render: { _tag: 'Text', lines: [entryLine] },
    },
    {
      _tag: 'Tool',
      operation: integrationsCancel.id,
      cli: { positional: ['id'] },
      render: { _tag: 'Text', lines: [entryLine] },
    },
    {
      _tag: 'Tool',
      operation: integrationsList.id,
      render: {
        _tag: 'Text',
        lines: [{ each: '', lines: [entryLine], empty: 'queue empty; mao integrations enqueue <thread>' }],
      },
    },
    {
      _tag: 'Tool',
      operation: integrationsWatch.id,
      render: { _tag: 'Text', lines: [entryLine] },
    },
  ],
})

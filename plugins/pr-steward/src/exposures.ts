import type { Exposure } from '@notrecode/runtime-contracts/exposure'
import { prStewardCheck, prStewardList, prStewardMerge, prStewardStatus, prStewardStop, prStewardWatch } from './contracts.ts'

const statusLines = [
  '{summary}',
  '[[{pr.url}]]',
  { each: 'actions', lines: ['{at|time}\t{kind}\t{detail|firstLine|head:120}'], empty: 'no actions yet.' },
  { when: '{also}', lines: [{ each: 'also', lines: ['also\t{id}\t{phase}\t{summary}'] }] },
]

/**
 * The steward's operations as tools (agents, MCP, `notre pr-steward …`, the web palette). `merge` is destructive and
 * refuses every caller but a person, so offering it to agents only lets them ask for it.
 */
export const prStewardExposures: ReadonlyArray<Exposure> = [
  {
    _tag: 'Tool',
    operation: prStewardWatch.id,
    cli: { path: ['pr-steward', 'watch'], positional: ['repo', 'number'], flags: { threadId: 'thread' } },
    render: { _tag: 'Text', lines: statusLines },
  },
  { _tag: 'Tool', operation: prStewardCheck.id, cli: { path: ['pr-steward', 'check'], positional: ['id'] }, render: { _tag: 'Text', lines: statusLines } },
  {
    _tag: 'Tool',
    operation: prStewardStatus.id,
    cli: { path: ['pr-steward', 'status'], positional: ['id'], capabilities: [] },
    render: { _tag: 'Text', lines: statusLines },
  },
  {
    _tag: 'Tool',
    operation: prStewardList.id,
    cli: { path: ['pr-steward', 'list'], capabilities: [] },
    render: {
      _tag: 'Text',
      lines: [
        {
          each: '',
          lines: ['{id}\t{phase}\t{summary}'],
          empty: 'no PR stewards; `notre pr-steward watch owner/repo --number 12 --thread <thread>` starts one.',
        },
      ],
    },
  },
  {
    _tag: 'Tool',
    operation: prStewardStop.id,
    cli: { path: ['pr-steward', 'stop'], positional: ['id'], capabilities: [] },
    render: { _tag: 'Text', lines: ['{summary}'] },
  },
  {
    _tag: 'Tool',
    operation: prStewardMerge.id,
    destructive: true,
    cli: { path: ['pr-steward', 'merge'], positional: ['id'] },
    render: { _tag: 'Text', lines: ['{summary}'] },
  },
]

import type { Exposure } from '@notrecode/runtime-contracts/exposure'
import { advisorAsk } from './contracts.ts'

/**
 * The advisor on every channel: the agent tool, MCP, `notre advisor ask` and the web palette, from this one declaration.
 * The thread id defaults from `NOTRE_THREAD_ID` inside a thread's turn, so an agent asks about the thread it works in.
 */
export const advisorExposures: ReadonlyArray<Exposure> = [
  {
    _tag: 'Tool',
    operation: advisorAsk.id,
    cli: {
      path: ['advisor', 'ask'],
      positional: [{ field: 'threadId', env: 'NOTRE_THREAD_ID' }, { field: 'question' }],
    },
    render: { _tag: 'Text', lines: ['{advice|chomp}', { status: '{model} · {inputTokens} in / {outputTokens} out' }] },
  },
]

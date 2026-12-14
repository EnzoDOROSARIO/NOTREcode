import { assert, describe, it } from '@effect/vitest'
import { ContextCards } from '@notrecode/runtime-contracts/context-cards'
import type { Message } from '@notrecode/threads/contracts'
import { Effect } from 'effect'
import { BackgroundJobs, finishedLingerMs } from '../src/background-jobs.ts'
import { backgroundJobsCard } from '../src/ui-metadata.ts'

/**
 * Owner 2026-12-14: the agent said it started a background job and nothing on the page showed it. The context column lists
 * the thread's background commands, read from the calls that started them and the notification that ends each.
 */
const agent = { kind: 'agent', id: 'agent:claude-code', installation: null } as const
const message = (seq: number, at: number, parts: Message['parts']): Message => ({
  id: `m${String(seq)}`,
  thread: 't1',
  seq,
  author: agent,
  parts,
  onBehalfOf: null,
  correlationId: `c${String(seq)}`,
  at,
})

const thread: ReadonlyArray<Message> = [
  message(1, 1_000, [
    {
      _tag: 'ToolCall',
      callId: 'land',
      tool: 'Bash',
      input: { command: 'tooling/land-line/land-line.sh abc thread-1', description: 'Land the stack', run_in_background: true },
    },
    { _tag: 'ToolResult', callId: 'land', output: 'Command running in background with ID: b1', isError: false },
  ]),
  message(2, 2_000, [
    { _tag: 'ToolCall', callId: 'fg', tool: 'Bash', input: { command: 'pnpm typecheck' } },
    { _tag: 'ToolResult', callId: 'fg', output: 'ok', isError: false },
  ]),
  message(3, 3_000, [
    { _tag: 'ToolCall', callId: 'check', tool: 'Bash', input: { command: 'node --run check', run_in_background: true } },
    { _tag: 'ToolResult', callId: 'check', output: 'Command running in background with ID: b2', isError: false },
  ]),
  message(4, 9_000, [{ _tag: 'ToolResult', callId: 'check', output: { status: 'completed', summary: 'check: 3 red' }, isError: false }]),
]

describe("the context column's Background jobs card", () => {
  it.effect('lists the commands run in the background, running first, with their live time or how they ended', () =>
    Effect.sync(() => {
      const rows = BackgroundJobs.of(thread, 10_000)
      assert.deepStrictEqual(
        rows.map(row => [row.callId, row.name, row.command, row.mark, row.since, row.result]),
        [
          ['land', 'Land the stack', 'tooling/land-line/land-line.sh abc thread-1', 'running', 1_000, ''],
          ['check', 'node --run check', '', 'passed', null, 'check: 3 red'],
        ],
      )
      const answer = { rows: rows.map(row => ({ ...row })), count: 2, running: 1, runningText: '1 running' }
      const card = ContextCards.view({ now: 10_000, card: backgroundJobsCard, answer, threadId: 't1' })
      assert.strictEqual(card?.summary, '1 running · 2 jobs')
      assert.strictEqual(card?.rows[0]?.label, 'Land the stack')
      assert.strictEqual(card?.rows[1]?.detail, 'check: 3 red')
    }),
  )

  it.effect('drops a command that ended long ago, and hides the card for a thread without any', () =>
    Effect.sync(() => {
      assert.deepStrictEqual(
        BackgroundJobs.of(thread, 9_000 + finishedLingerMs + 1).map(row => row.callId),
        ['land'],
      )
      assert.isNull(ContextCards.view({ now: 0, card: backgroundJobsCard, answer: { rows: [], count: 0, running: 0, runningText: '' }, threadId: 't1' }))
    }),
  )
})

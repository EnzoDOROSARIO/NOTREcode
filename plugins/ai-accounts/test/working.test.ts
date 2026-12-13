import { assert, describe, it } from '@effect/vitest'
import { definePlugin } from '@notrecode/kernel/plugin'
import { awaitEvent, runKind, runsPlugin, runsSignal, runsStart, WaitOutcome } from '@notrecode/runs'
import { Effect, Schema } from 'effect'
import { accountsAdd, accountsSelect, accountsWorking } from '../src/contracts.ts'
import { accountsKernel } from './harness.ts'

/** A turn that parks until its thread's `done` event: a run still going, as a working thread's is. */
const turnsPlugin = definePlugin({
  id: 'fixture-turns',
  version: '1.0.0',
  setup: Effect.succeed(
    runKind({
      kind: 'fixture.turn',
      description: 'Waits for the done event.',
      input: Schema.Struct({}),
      output: WaitOutcome,
      run: () => awaitEvent('done', { key: 'signal' }),
    }),
  ),
})

describe('accounts.working', () => {
  it.effect('names, per account, the threads with a run still going under the account they were routed to', () =>
    Effect.gen(function* () {
      const { kernel } = yield* accountsKernel({ plugins: [runsPlugin(), turnsPlugin] })
      yield* kernel.invoke(accountsAdd, { id: 'first', kind: 'claude', priority: 0 })
      yield* kernel.invoke(accountsAdd, { id: 'second', kind: 'claude', priority: 1 })
      // Routing records each thread's account; a pinned one reaches the second account.
      yield* kernel.invoke(accountsSelect, { kind: 'claude', thread: 'a' })
      yield* kernel.invoke(accountsSelect, { kind: 'claude', thread: 'b' })
      yield* kernel.invoke(accountsSelect, { kind: 'claude', thread: 'c', exclude: ['first'] })
      for (const thread of ['a', 'b', 'c']) yield* kernel.invoke(runsStart, { kind: 'fixture.turn', input: {}, threadId: thread, runId: `turn-${thread}` })
      // Thread b's turn ends: it no longer counts.
      yield* kernel.invoke(runsSignal, { event: 'done', runId: 'turn-b' })

      const working = yield* kernel.invoke(accountsWorking, {})
      const byAccount = Object.fromEntries(working.map(entry => [entry.account, [...entry.threads].sort()]))
      assert.deepStrictEqual(byAccount, { first: ['a'], second: ['c'] })
    }),
  )

  it.effect('answers no account working when nothing runs', () =>
    Effect.gen(function* () {
      const { kernel } = yield* accountsKernel({ plugins: [runsPlugin()] })
      yield* kernel.invoke(accountsAdd, { id: 'first', kind: 'claude' })
      yield* kernel.invoke(accountsSelect, { kind: 'claude', thread: 'a' })
      assert.deepStrictEqual(yield* kernel.invoke(accountsWorking, {}), [])
    }),
  )
})

import { assert, describe, it } from '@effect/vitest'
import { KernelClient } from '@notrecode/web-plugin/client'
import { Effect, Schema, Stream } from 'effect'
import { threadsMentionSource } from '../src/ui-metadata.ts'
import { MentionRows } from '../src/ui/mention-rows.ts'

/**
 * 2026-12-26: every `@` typed in a composer read the newest mails of the whole installation (1.85 and 2.33 s on a busy
 * server), though the list shows a mail only once `@mail:` is typed.
 */

/** A kind the list offers only by its name, as `@mail:` is. */
const named = { ...threadsMentionSource, kind: 'mail', alias: 'm', title: 'Messages', operation: 'agents.read', bare: 0 }

const reading = (asked: Array<string>): KernelClient['Service'] => ({
  participant: { id: 'local', kind: 'human' },
  invoke: operation =>
    operation.id === 'ui.contributions'
      ? Schema.decodeUnknownEffect(operation.output)([threadsMentionSource, named]).pipe(Effect.orDie)
      : Effect.die(`no ${operation.id} in this test`),
  invokeById: operation =>
    Effect.sync(() => {
      asked.push(operation)
      return []
    }),
  stream: operation => Stream.die(`no ${operation.id} in this test`),
  generations: Stream.empty,
  status: Stream.empty,
  nextAttempt: Stream.empty,
  retryNow: Effect.void,
  protocol: Effect.succeed(2),
  backlog: Effect.succeed({ streams: 0, queued: 0 }),
})

const readFor = Effect.fn(function* (draft: string) {
  const asked: Array<string> = []
  const answers = yield* MentionRows.load({ draft, threadId: 't1' }).pipe(Stream.runCollect, Effect.provideService(KernelClient, reading(asked)))
  assert.strictEqual(answers.at(-1)?.loading, false, `the list for ${draft} says it is complete`)

  return asked
})

describe('the sources an @ reads', () => {
  it.effect('leave out a kind that is listed only by its name, until that name is typed', () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* readFor('@'), [threadsMentionSource.operation])
      assert.deepStrictEqual(yield* readFor('ask @rev'), [threadsMentionSource.operation])
      assert.deepStrictEqual(yield* readFor('@mail:rev'), ['agents.read'])
      assert.deepStrictEqual(yield* readFor('@m:'), ['agents.read'])
    }),
  )
})

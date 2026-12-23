import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { Effect } from 'effect'
import { UnreadRetry } from '../src/unread-retry.ts'

const agent = 'claude-code'
const threadId = 'thread-1'

/** The rounds, of the first `count`, in which the thread was tried again; `refuse` answers each try. */
const triedRounds = (options: { readonly count: number; readonly model: string | null; readonly refuse: (round: number) => string }) =>
  Effect.gen(function* () {
    const kernel = yield* makeKernel([])
    const tried: Array<number> = []
    const keep = (reason: string) => UnreadRetry.keep({ agent, threadId, reason, model: options.model })
    yield* Effect.gen(function* () {
      yield* keep(options.refuse(0))
      yield* Effect.forEach(
        Array.from({ length: options.count }, (_, index) => index + 1),
        round =>
          UnreadRetry.retryAll({
            agent,
            modelOf: () => Effect.succeed('foreign/model'),
            resume: () =>
              Effect.andThen(
                Effect.sync(() => tried.push(round)),
                keep(options.refuse(round)),
              ),
          }),
      )
    }).pipe(Effect.provideService(Kernel, kernel))

    return tried
  }).pipe(Effect.scoped)

describe('input whose turn is refused again and again', () => {
  it.effect('waits twice as long after each refusal for the same reason, up to 15 rounds', () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* triedRounds({ count: 62, model: null, refuse: () => 'no workspace' }), [1, 3, 7, 15, 30, 45, 60])
    }),
  )

  it.effect('is tried at the next round once the reason is another one', () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* triedRounds({ count: 10, model: null, refuse: round => (round < 7 ? 'no workspace' : 'no account') }), [1, 3, 7, 8, 10])
    }),
  )

  it.effect('starts nothing while its thread keeps the refused model', () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* triedRounds({ count: 5, model: 'foreign/model', refuse: () => 'foreign' }), [])
    }),
  )
})

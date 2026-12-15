import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Effect, Option, Schema } from 'effect'
import { activityList } from '../src/contracts.ts'
import { activityPlugin } from '../src/index.ts'
import { Since, sinceMillis } from '../src/since.ts'

/**
 * `activity.list`'s window is a Schema: the input contract accepts `30m` / `2h` / `7d` and refuses anything else, and the
 * body reads milliseconds through the Schema instead of parsing (or throwing). A window the pattern or the amount rejects
 * is an `InvalidInput` decode error carrying the boundary hint, never a defect.
 */

const kernel = () => makeKernel([activityPlugin({ kinds: [] })])

describe('activity.since', () => {
  it.effect('reads a window as milliseconds and keeps the text a person types as the encoded side', () =>
    Effect.sync(() => {
      assert.strictEqual(Option.getOrThrow(sinceMillis('30m')), 1_800_000)
      assert.strictEqual(Option.getOrThrow(sinceMillis('2h')), 7_200_000)
      assert.strictEqual(Option.getOrThrow(sinceMillis('7d')), 604_800_000)
      assert.strictEqual(Option.getOrThrow(sinceMillis('0m')), 0, 'a zero window is a window: every row at or after now')
      assert.isTrue(Option.isNone(sinceMillis('banana')), 'no unit')
      assert.isTrue(Option.isNone(sinceMillis('2x')), 'an unknown unit')
      assert.isTrue(Option.isNone(sinceMillis('m')), 'no amount')
      assert.isTrue(Option.isNone(sinceMillis('999999999999999999999m')), 'an amount past a safe integer')
      // The operation's input carries the same Schema, so the boundary takes the text and nothing else.
      const input = Schema.decodeUnknownSync(activityList.input)
      assert.strictEqual(input({ since: '2h' }).since, '2h')
      assert.isTrue(Option.isNone(Schema.decodeUnknownOption(activityList.input)({ since: '2x' })))
    }),
  )

  it.effect('answers a bad activity.list window as InvalidInput with the CLI-rendered hint, never as a defect', () =>
    Effect.gen(function* () {
      const started = yield* kernel()
      for (const since of ['banana', '2x', '999999999999999999999m']) {
        const error = yield* Effect.flip(started.invokeEncoded('activity.list', { since }))
        assert.strictEqual(error._tag, 'InvalidInput', `${since} is a decode error, not a defect`)
        if (error._tag !== 'InvalidInput') return
        assert.include(error.hint ?? '', 'input Schema', 'the hint names what to change')
      }
    }).pipe(Effect.scoped),
  )

  it.effect('lists the timeline for a window the Schema accepts', () =>
    Effect.gen(function* () {
      const started = yield* kernel()
      const listed = yield* started.invoke(activityList, { since: '1h' })
      assert.deepStrictEqual(listed.entries, [])
      assert.deepStrictEqual(listed.kinds, [])
    }).pipe(Effect.scoped),
  )

  it.effect('refuses the amount the old parser threw on, at the boundary', () =>
    Effect.sync(() => {
      assert.isTrue(Option.isSome(Schema.decodeUnknownOption(Since)('999m')), 'a large but exact amount stays a window')
      assert.isTrue(Option.isNone(Schema.decodeUnknownOption(Since)('999999999999999999999m')))
    }),
  )
})

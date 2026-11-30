import { assert, it } from '@effect/vitest'
import { Effect, Schema } from 'effect'
import { runsSimulate } from '../src/simulate.ts'
import { platform, restart, scratch } from './fixtures.ts'

it.live('simulates custom steps deterministically and recovers from a crash', () =>
  Effect.gen(function* () {
    const input = yield* Schema.decodeUnknownEffect(runsSimulate.input)({
      steps: [
        { _tag: 'activity', name: 'a', millis: 10 },
        { _tag: 'timer', name: 't', millis: 1000 },
        { _tag: 'activity', name: 'b', millis: 10 },
      ],
      seed: 7,
      faults: 'crash',
    })
    const { db } = yield* scratch
    yield* restart({
      db,
      use: session =>
        Effect.gen(function* () {
          const first = yield* session.kernel.invoke(runsSimulate, input)
          const second = yield* session.kernel.invoke(runsSimulate, input)
          const clean = yield* session.kernel.invoke(runsSimulate, { ...input, faults: 'none' })
          assert.strictEqual(first.state, 'completed')
          assert.strictEqual(JSON.stringify(first.trace), JSON.stringify(second.trace))
          assert.strictEqual(first.crashes.length, 1)
          assert.strictEqual(first.state, clean.state)
          assert.deepStrictEqual(first.output, clean.output)
          assert.deepStrictEqual(
            first.journal.map(entry => [entry.step, entry.write, entry.name, entry.result]),
            clean.journal.map(entry => [entry.step, entry.write, entry.name, entry.result]),
          )
        }),
    })
  }).pipe(Effect.provide(platform)),
)

it('rejects ambiguous, oversized and invalid workflows', () => {
  const decode = Schema.decodeUnknownSync(runsSimulate.input)
  const step = { _tag: 'timer', name: 't', millis: 1 }
  assert.throws(() => decode({ seed: 1 }))
  assert.throws(() => decode({ workflow: 'saga', steps: [step], seed: 1 }))
  assert.throws(() => decode({ steps: Array.from({ length: 51 }, () => step), seed: 1 }))
  assert.throws(() => decode({ steps: [{ ...step, millis: -1 }], seed: 1 }))
  assert.doesNotThrow(() => decode({ steps: [{ _tag: 'event', name: 'go', timeoutMillis: 10 }], seed: 1 }))
})

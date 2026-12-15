// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { Effect, Schema } from 'effect'
import { loading, SandboxReadFailed } from '../sandbox/islands.ts'

/**
 * A sandbox island that cannot load its module is a recoverable failure with a next step, so `Effect.catchTag` names it:
 * a driver -- a test, a replay, an agent reading the page -- then tells it from a real bug.
 */

describe('the sandbox', () => {
  it.effect('fails a scene island that does not load as a tagged error with a next step', () =>
    Effect.gen(function* () {
      const failure = yield* loading(() => Promise.reject(new Error('no such module'))).pipe(
        Effect.catchTag('SandboxReadFailed', error => Effect.succeed(error)),
      )
      assert.instanceOf(failure, SandboxReadFailed)
      assert.include(failure.message, 'the island did not load: Error: no such module')
      assert.include(failure.hint, 'apps/web/sandbox/islands.ts')
    }),
  )

  it.effect('answers a module that loads, so only a real failure is tagged', () =>
    Effect.gen(function* () {
      assert.deepEqual(yield* loading(() => Promise.resolve({ scene: 'health' })), { scene: 'health' })
    }),
  )

  it('decodes its own failure: a driver reading a log sees the reason and the hint', () => {
    const decoded = Schema.decodeUnknownSync(SandboxReadFailed)({
      _tag: 'SandboxReadFailed',
      message: 'the page could not read the answer',
      hint: 'Press Replay',
    })
    assert.strictEqual(decoded.message, 'the page could not read the answer')
  })
})

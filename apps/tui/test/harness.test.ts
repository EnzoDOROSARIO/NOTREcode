import { assert, describe, it } from '@effect/vitest'
import { Cause, Effect, Exit } from 'effect'
import { TuiModel } from '../src/app/model.ts'
import { darkTheme } from '../src/app/theme.ts'
import { view } from '../src/app/view.ts'
import { makeFrames } from './harness.ts'

/**
 * The frame waits, without a runtime: `makeFrames.until` has to fail with the last frame drawn when no frame matches.
 * `it.effect` hands the test a TestClock, so a bound scheduled on that clock never fires and the wait hangs until vitest's
 * own timeout, with nothing to say about the frame that was missing.
 */
describe('the frame wait', () => {
  it.effect('a frame that never comes fails with the last frame drawn', () =>
    Effect.gen(function* () {
      const frames = yield* makeFrames
      const model = TuiModel.initial({ width: 80, height: 24, channel: 'local' })
      yield* frames.onFrame(view(model, darkTheme), model)

      const exit = yield* Effect.exit(frames.until(seen => seen.text.includes('a frame that is never drawn'), { timeoutMs: 50 }))
      assert.isTrue(Exit.isFailure(exit), 'a frame that never comes fails the wait')
      const failure = Exit.isFailure(exit) ? Cause.pretty(exit.cause) : ''
      assert.include(failure, 'no matching frame; last frame:')
      assert.include(failure, '○ connecting', 'the failure prints the last frame drawn')
    }),
  )
})

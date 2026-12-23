import { assert, describe, it } from '@effect/vitest'
import { Effect, Random } from 'effect'
import { CompactWindowTrials } from '../src/compact-window-trial.ts'

const trial = { model: 'claude-opus-5-6', windows: [200_000, 233_000] } as const

describe('the compaction window a new session is given', () => {
  it.effect('is none without a trial, on another model, or on a session that names no model', () =>
    Effect.gen(function* () {
      assert.isUndefined(yield* CompactWindowTrials.draw(undefined, 'claude-opus-5-6'))
      assert.isUndefined(yield* CompactWindowTrials.draw(trial, 'claude-opus-5-5'))
      assert.isUndefined(yield* CompactWindowTrials.draw(trial, 'sonnet'))
      assert.isUndefined(yield* CompactWindowTrials.draw(trial, null))
      assert.isUndefined(yield* CompactWindowTrials.draw(trial, undefined))
    }),
  )

  it.effect('is one of the trial’s for its model, by full id or by the alias a CLI resolves into it', () =>
    Effect.gen(function* () {
      const windows: ReadonlyArray<number | undefined> = trial.windows
      assert.include(windows, yield* CompactWindowTrials.draw(trial, 'claude-opus-5-6'))
      assert.include(windows, yield* CompactWindowTrials.draw(trial, 'opus'))
    }),
  )

  it.effect('gives every window of the trial its share', () =>
    Effect.gen(function* () {
      const drawn = yield* Effect.replicateEffect(CompactWindowTrials.draw(trial, 'claude-opus-5-6'), 200).pipe(Random.withSeed('trial'))
      const wide = drawn.filter(window => window === 233_000).length
      assert.isAbove(wide, 60)
      assert.isBelow(wide, 140)
    }),
  )
})

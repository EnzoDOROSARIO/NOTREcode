import { assert, describe, it } from '@effect/vitest'
import { Effect, Fiber, Ref } from 'effect'
import { TestClock } from 'effect/testing'
import { restartsAfter, restartWhenIdle } from '../src/auto-restart.ts'
import type { UpdateApplied } from '../src/contracts.ts'

const applied = (input: Partial<UpdateApplied>): UpdateApplied => ({
  from: 'a1b2c3d4',
  to: 'yxvllqnt',
  count: 2,
  ran: ['node apps/cli/build.ts --no-binaries'],
  problem: null,
  next: [],
  status: {
    checkout: null,
    behind: 0,
    ahead: 0,
    restart: 0,
    incoming: [],
    files: 0,
    installs: false,
    fetchedAt: null,
    canApply: false,
    blocked: null,
    commands: [],
    unavailable: null,
  },
  ...input,
})

describe('auto-restart after an update', () => {
  it('restarts only after an update that moved the checkout and built', () => {
    assert.isTrue(restartsAfter(applied({})))
    assert.isFalse(restartsAfter(applied({ problem: 'node apps/cli/build.ts --no-binaries exited with 1' })))
    assert.isFalse(restartsAfter(applied({ to: 'a1b2c3d4' })))
  })

  it.effect('idle waits until no run is driving, then restarts once', () =>
    Effect.gen(function* () {
      const driving = yield* Ref.make<ReadonlyArray<string>>(['run-1'])
      const restarts = yield* Ref.make(0)
      const fiber = yield* Effect.forkChild(
        restartWhenIdle({ mode: 'idle', driving: Ref.get(driving), restart: Ref.update(restarts, n => n + 1), checkEvery: '5 seconds' }),
      )
      yield* TestClock.adjust('1 minute')
      assert.strictEqual(yield* Ref.get(restarts), 0)
      yield* Ref.set(driving, [])
      yield* TestClock.adjust('5 seconds')
      yield* Fiber.join(fiber)
      assert.strictEqual(yield* Ref.get(restarts), 1)
    }),
  )

  it.effect('idle treats an unreadable runs list as busy', () =>
    Effect.gen(function* () {
      const restarts = yield* Ref.make(0)
      yield* Effect.forkChild(
        restartWhenIdle({ mode: 'idle', driving: Effect.fail('down'), restart: Ref.update(restarts, n => n + 1), checkEvery: '5 seconds' }),
      )
      yield* TestClock.adjust('1 minute')
      assert.strictEqual(yield* Ref.get(restarts), 0)
    }),
  )

  it.effect('immediately restarts with runs still driving', () =>
    Effect.gen(function* () {
      const restarts = yield* Ref.make(0)
      yield* restartWhenIdle({ mode: 'immediately', driving: Effect.succeed(['run-1']), restart: Ref.update(restarts, n => n + 1), checkEvery: '5 seconds' })
      assert.strictEqual(yield* Ref.get(restarts), 1)
    }),
  )
})

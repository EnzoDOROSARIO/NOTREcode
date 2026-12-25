import { assert, describe, it } from '@effect/vitest'
import { Deferred, Effect, Exit, Fiber } from 'effect'
import { ClaudeSessions } from '../src/claude-session.ts'

/** A turn that takes the thread's lock and then does `rest`, as a turn does until its session is connected. */
const turn = <A, E>(threadId: string, rest: Effect.Effect<A, E>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const lock = yield* ClaudeSessions.startLock(threadId)
      yield* lock.take
      return yield* rest
    }),
  )

/** Ends only when nobody holds the lock any more. */
const next = (threadId: string) => turn(threadId, Effect.succeed('ran')).pipe(Effect.timeout('5 seconds'))

describe('the lock of the turn that looks for its session', () => {
  it.live('is free after a turn that failed or crashed', () =>
    Effect.gen(function* () {
      assert.isTrue(Exit.isFailure(yield* Effect.exit(turn('failed', Effect.fail('the CLI did not start')))))
      assert.strictEqual(yield* next('failed'), 'ran')
      assert.isTrue(Exit.isFailure(yield* Effect.exit(turn('crashed', Effect.die('a defect')))))
      assert.strictEqual(yield* next('crashed'), 'ran')
    }),
  )

  it.live('is free after a turn stopped while it held it, or while it waited for it', () =>
    Effect.gen(function* () {
      const holds = yield* Deferred.make<void>()
      const holder = yield* Effect.forkChild(turn('stopped', Effect.andThen(Deferred.succeed(holds, undefined), Effect.never)))
      yield* Deferred.await(holds)
      const waiter = yield* Effect.forkChild(turn('stopped', Effect.void), { startImmediately: true })
      const last = yield* Effect.forkChild(next('stopped'), { startImmediately: true })
      yield* Fiber.interrupt(waiter)
      yield* Fiber.interrupt(holder)
      assert.strictEqual(yield* Fiber.join(last), 'ran')
    }),
  )

  it.live('is not waited for by the turn that has it', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const lock = yield* ClaudeSessions.startLock('again')
        yield* lock.take
        yield* lock.take.pipe(Effect.timeout('5 seconds'))
        // Two releases give back one place, not two.
        yield* lock.release
        yield* lock.release
        const holds = yield* Deferred.make<void>()
        yield* Effect.forkScoped(turn('again', Effect.andThen(Deferred.succeed(holds, undefined), Effect.never)))
        yield* Deferred.await(holds)
        const second = yield* Effect.forkScoped(turn('again', Effect.void), { startImmediately: true })
        assert.isUndefined(second.pollUnsafe(), 'one turn at a time')
      }),
    ),
  )
})

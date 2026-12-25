import { Effect, Scheduler } from 'effect'
import { TestClock } from 'effect/testing'

/**
 * Lets `millis` pass in steps, each once the page is done with the one before: a page's fibers take several turns to
 * reach their next timer, and a clock that jumps ahead of them starts that timer late.
 */
const pass = (millis: number) =>
  Effect.repeat(Effect.andThen(Effect.repeat(Effect.yieldNow, { times: 19 }), TestClock.adjust('10 millis')), { times: millis / 10 - 1 })

/** Runs a page's mount on the test's own scheduler, so `pass` waits for the page's work too. */
const mounted = <A, E, R>(mount: Effect.Effect<A, E, R>) =>
  Effect.flatMap(Scheduler.Scheduler, scheduler => Effect.provideService(mount, Scheduler.Scheduler, scheduler))

/** The test clock for a component mounted in a page. */
export const PageTime = { pass, mounted }

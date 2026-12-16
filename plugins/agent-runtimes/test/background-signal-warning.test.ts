import { assert, describe, it } from '@effect/vitest'
import { PlanDrift } from '@notrecode/kernel/errors'
import { Effect, type Fiber, Logger, References } from 'effect'
import { backgroundStepFailed } from '../src/background-step-failed.ts'

const annotationsOf = (fiber: Fiber.Fiber<unknown, unknown>) => fiber.getRef(References.CurrentLogAnnotations)

interface Logged {
  readonly level: string
  readonly message: ReadonlyArray<unknown>
  readonly annotations: ReturnType<typeof annotationsOf>
}

/** Runs `effect` with a logger that collects each event's level, message and annotations instead of printing them. */
const loggedWhile = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const logged: Array<Logged> = []
    const logger = Logger.make<unknown, void>(options => {
      logged.push({
        level: options.logLevel,
        message: Array.isArray(options.message) ? options.message : [options.message],
        annotations: annotationsOf(options.fiber),
      })
    })
    yield* effect.pipe(Effect.provide(Logger.layer([logger], { mergeWithExisting: false })))

    return logged
  })

const work = { threadId: 'thread-1', keeperId: 'session-abc', after: 2564, tasks: 1 }

// 2026-12-16 02:36: the signal that moved a background run out of its wait failed with PlanDrift, logged at debug only,
// and the run sat `running` with no driver for 8.5 h with nothing in serve.log.
describe('a background-work run step that fails', () => {
  it.effect('warns with the run, its kind, the thread and the error tag, and no error payload', () =>
    Effect.gen(function* () {
      const drift = new PlanDrift({ expected: 'a', actual: 'b', added: [], removed: ['fleet@1.0.0'], hint: 'secret-looking hint' })
      const logged = yield* loggedWhile(
        Effect.fail(drift).pipe(Effect.catchCause(backgroundStepFailed({ step: 'signal', kind: 'agent.external.claude-code.background', work }))),
      )

      assert.strictEqual(logged.length, 1)
      assert.strictEqual(logged[0]?.level, 'Warn')
      assert.deepStrictEqual(logged[0]?.annotations, {
        event: 'agent.background.failed',
        step: 'signal',
        runId: 'background-session-abc-2564',
        kind: 'agent.external.claude-code.background',
        threadId: 'thread-1',
        errorTag: 'PlanDrift',
      })
      assert.notInclude(JSON.stringify(logged[0]?.message), 'secret-looking hint')
    }),
  )
})

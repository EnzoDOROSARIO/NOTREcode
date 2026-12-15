import { assert, describe, it } from '@effect/vitest'
import { Cause, Effect, Logger } from 'effect'
import { logUnlessNormalEnd } from '../src/protocol-codex-app-server.ts'

/** One log event as the test reads it: the message it was logged with, and every cause it carried, as text. */
interface Logged {
  readonly message: ReadonlyArray<unknown>
  readonly causes: string
}

/**
 * Runs an effect with a logger that collects instead of printing, so what the reader logs is readable as data. The
 * logger records on its own call, outside any fiber bookkeeping, which keeps the order a fiber would not.
 */
const loggedWhile = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const logged: Array<Logged> = []
    const logger = Logger.make<unknown, void>(options => {
      const message = Array.isArray(options.message) ? options.message : [options.message]
      const causes = [options.cause, ...message.filter(Cause.isCause)].map(cause => Cause.pretty(cause)).join('\n')
      logged.push({ message, causes })
    })
    const value = yield* effect.pipe(Effect.provide(Logger.layer([logger], { mergeWithExisting: false })))

    return { value, logged }
  })

/** The guard every reader fiber of this transport ends through, named once so a site that forgets it reads the same. */
const reader = logUnlessNormalEnd('the codex app-server reader stopped')

describe('codex app-server reader', () => {
  it.effect('a decode defect on the app-server reader is not silent', () =>
    Effect.gen(function* () {
      const defect = new Error('codex app-server: one stdout line is not utf-8')
      // The shape of the reader fiber in `codexAppServerThread`: whatever its line handler ends with goes through here,
      // and a cause that is not an interruption is the only record that it stopped.
      const { logged } = yield* loggedWhile(Effect.catchCause(Effect.die(defect), reader))
      assert.strictEqual(logged.length, 1, `expected one warning, got ${JSON.stringify(logged)}`)
      assert.strictEqual(logged[0]?.message[0], 'the codex app-server reader stopped')
      assert.match(logged[0]?.causes ?? '', /one stdout line is not utf-8/)
    }),
  )

  it.effect('an interrupted reader closes without a warning: the session scope owns that exit', () =>
    Effect.gen(function* () {
      const { logged } = yield* loggedWhile(Effect.catchCause(Effect.failCause(Cause.interrupt()), reader))
      assert.deepStrictEqual(logged, [], 'closing the session interrupts the reader: that is not a failure to report')
    }),
  )

  it.effect('a reader whose stream ended normally stays quiet: a finished producer is not a failure', () =>
    Effect.gen(function* () {
      // `Cause.Done` is what a queue signals when it ends, and what a peer's outbox ends with; a warning per closed
      // peer would bury the one cause that is worth reading.
      const { logged } = yield* loggedWhile(Effect.catchCause(Effect.failCause(Cause.fail(Cause.Done())), reader))
      assert.deepStrictEqual(logged, [], 'a finished stream is a normal end, not a cause to warn about')
    }),
  )
})

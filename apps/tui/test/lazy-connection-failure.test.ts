import { assert, describe, it } from '@effect/vitest'
import type { Connection } from '@notrecode/sdk/client'
import { Effect, Schema } from 'effect'
import { lazyConnection, TuiConnectFailed } from '../src/lazy-connection.ts'

/**
 * `notre tui --url` and a standalone local start load the runtime on the first call, so the connect happens inside a call
 * and not at boot. A refused connect used to be a rejected promise inside `Effect.promise`, which the runtime reports as
 * a defect: a stack in the log, the terminal left in raw mode, and no recovery path for the person reading it. It is a
 * typed failure of that first call instead, carrying the hint that names what to fix.
 */

/** A connect that cannot open its target: the shape of `notre tui --url` against nothing listening. */
const unreachable = (url: string): Effect.Effect<Connection, TuiConnectFailed> =>
  Effect.tryPromise({
    try: () => Promise.reject(new Error(`connect ECONNREFUSED ${url}`)),
    catch: error =>
      new TuiConnectFailed({
        message: `could not open the remote connection to ${url}: ${String(error)}`,
        hint: `Check that \`notre serve\` listens on ${url}: \`notre server status\` prints the address it bound, and \`notre serve\` starts one.`,
      }),
  })

describe('a connection whose load fails', () => {
  it.effect('fails the first call with TuiConnectFailed and a hint, not a defect', () =>
    Effect.gen(function* () {
      const connection = lazyConnection({ channel: 'remote', load: unreachable('http://127.0.0.1:1') })
      const failure = yield* Effect.flip(connection.invokeEncoded('threads.list', {}))
      assert.isTrue(Schema.is(TuiConnectFailed)(failure), 'the failure is the typed connect failure, not a defect')
      const connect = yield* Schema.decodeUnknownEffect(TuiConnectFailed)(failure)
      assert.include(connect.message, 'could not open the remote connection to http://127.0.0.1:1')
      assert.include(connect.hint, 'notre server status')
    }),
  )
})

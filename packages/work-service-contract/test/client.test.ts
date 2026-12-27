import { assert, describe, it } from '@effect/vitest'
import { Clock, Effect, Redacted } from 'effect'
import { HttpClient } from 'effect/http'
import { makeWorkService } from '../src/client.ts'

/**
 * The client on its own: a connection that holds nothing has an end, and the token it holds is never in what it says.
 * The service behind it is the system test's; here there is no service at all.
 */

/** A client that never answers, as a connection that hangs does. */
const silent = HttpClient.make(() => Effect.never)

const invented = 'https://work.example.com/workspaces/invented'

describe('the work service client', () => {
  it.live(
    'gives up on a connection that holds nothing, so a caller is never left waiting',
    () =>
      Effect.gen(function* () {
        const started = yield* Clock.currentTimeMillis
        const failed = yield* makeWorkService({ url: invented, timeout: '50 millis' }).pipe(
          Effect.flatMap(service => service.list()),
          Effect.flip,
        )
        const took = (yield* Clock.currentTimeMillis) - started

        assert.strictEqual(failed.status, undefined, 'no answer came, so the command may or may not have run')
        assert.isBelow(took, 10_000, 'it ended on its own timeout, not when the test did')
      }).pipe(Effect.provideService(HttpClient.HttpClient, silent)),
    20_000,
  )

  it.live(
    'says nothing of the token it holds, in its own shape or in what it says on a failure',
    () =>
      Effect.gen(function* () {
        const token = 'synth-token-9f5a2c'
        const service = yield* makeWorkService({ url: invented, token: Redacted.make(token), timeout: '50 millis' })
        const failed = yield* service.list().pipe(Effect.flip)

        assert.isFalse(JSON.stringify(service).includes(token), 'the service object carries the token closed')
        assert.isFalse(`${failed.message} ${failed.hint}`.includes(token), 'and a failure says nothing of it')
        assert.isTrue(failed.message.includes(invented), 'it names where it failed instead')
      }).pipe(Effect.provideService(HttpClient.HttpClient, silent)),
    20_000,
  )
})

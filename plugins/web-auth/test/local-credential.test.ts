import { assert, describe, it } from '@effect/vitest'
import { Effect, Option } from 'effect'
import { LoginSession } from '../src/web/session.ts'
// @vitest-environment happy-dom

/**
 * A page asks `/web/local` for its next credential while one server replaces another. An ask that reached nobody used to
 * read as "this server signs people in", which ended the page's connection for good.
 */
describe('renewing the loopback page’s credential', () => {
  it.effect('an ask nothing answers keeps the credential, so the page asks again', () =>
    Effect.gen(function* () {
      // Nothing listens at this page's origin.
      globalThis.location.href = 'http://127.0.0.1:1/'
      const credential = LoginSession.localCredential('held')
      assert.deepStrictEqual(yield* credential.renew, Option.some('held'))
      assert.strictEqual(credential.current(), 'held')
    }),
  )
})

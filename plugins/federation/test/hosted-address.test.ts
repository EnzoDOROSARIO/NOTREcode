import { assert, describe, it } from '@effect/vitest'
import { RuntimeServerAddress } from '@notrecode/runtime-contracts/services'
import { Effect } from 'effect'
import { federationPublicUrl } from '../src/hosted.ts'

/** Peers reach a federated installation by the URL in its host records, so the entry refuses an address that moves. */
describe('the federation entry address', () => {
  const at = (host: string, port: number) => Effect.provideService(RuntimeServerAddress, { host, port })

  it.effect('defaults to the fixed server address', () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* federationPublicUrl({}).pipe(at('127.0.0.1', 7340)), 'http://127.0.0.1:7340')
    }),
  )

  it.effect('takes publicUrl over the server address', () =>
    Effect.gen(function* () {
      const url = yield* federationPublicUrl({ publicUrl: 'https://notre.example' }).pipe(at('0.0.0.0', 0))
      assert.strictEqual(url, 'https://notre.example')
    }),
  )

  it.effect('refuses a moving port, a wildcard host or no server with the settings to fix', () =>
    Effect.gen(function* () {
      for (const run of [at('127.0.0.1', 0), at('0.0.0.0', 7340), at('::', 7340), (effect: Effect.Effect<string, unknown>) => effect]) {
        const error = yield* Effect.flip(run(federationPublicUrl({})))
        // SAFETY: every run above fails with FederationAddressUnfixed, a tagged error carrying `hint`.
        assert.strictEqual((error as { _tag: string })._tag, 'FederationAddressUnfixed')
        // SAFETY: same error as the line above.
        assert.include((error as { hint: string }).hint, 'plugins.builtin.federation.config.publicUrl')
      }
    }),
  )
})

import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { SecretBackendFailure, secretBackends, secretsBackendNames, secretsSet } from '@notrecode/runtime-contracts/secret-backends'
import { Effect, FileSystem, Redacted } from 'effect'
import { fileBackend } from '../src/file.ts'
import { secretStoresPlugin } from '../src/plugin.ts'
import { wincredBackend } from '../src/wincred.ts'

/** A value no error or output may contain: the test's stand-in for a pasted API key. */
const sentinel = 'sk-wincred-never-stored-41d9'

/** Every platform notrecode runs on: the wincred row's answer must not depend on which one asks. */
const platforms = ['darwin', 'linux', 'win32'] as const

interface Session {
  readonly home: string
  readonly kernel: KernelShape
}

/**
 * One kernel over a scratch home whose chain lists the Credential Manager row first, as a Windows install does, and the
 * plain file store after it, as every install does (`writeTo` optionally names the store `secrets.set` must use).
 */
const inSession = <A, E>(options: { readonly platform: string; readonly writeTo?: string }, use: (session: Session) => Effect.Effect<A, E>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-wincred-' })
    const file = yield* fileBackend({ home })
    const kernel = yield* makeKernel([secretStoresPlugin({ home, platform: options.platform, backends: [wincredBackend, file], writeTo: options.writeTo })])
    return yield* use({ home, kernel })
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

describe('the wincred row', () => {
  for (const platform of platforms)
    it.effect(`${platform}: reports \`unsupported\`, is not writable, and never receives a new key`, () =>
      inSession({ platform }, ({ kernel }) =>
        Effect.gen(function* () {
          const report = yield* kernel.invoke(secretBackends, {})
          const row = report.backends.find(each => each.id === 'wincred')
          // A status row only: no Credential Manager integration exists yet, so every probe is unsupported.
          assert.deepInclude(row, { state: 'unsupported', writable: false })
          // The one next step names a backend that works here, not the Credential Manager.
          assert.isString(row?.next)
          assert.include(row?.next, 'file backend')
          // New keys go to the store that works: naming wincred in the config cannot make it the target.
          assert.strictEqual(report.writeTo, 'file')
        }),
      ),
    )
})

describe('secrets.set that names wincred', () => {
  it.effect('refuses with a hint naming the backends that work here, and stores nothing', () =>
    inSession({ platform: 'linux', writeTo: 'wincred' }, ({ kernel }) =>
      Effect.gen(function* () {
        const failure = yield* Effect.flip(kernel.invoke(secretsSet, { value: Redacted.make(sentinel), alias: 'K' }))
        assert.instanceOf(failure, SecretBackendFailure)
        assert.strictEqual(failure.backend, 'wincred')
        assert.include(failure.message, 'wincred')
        // The hint names the store that works on this machine and the setting that sends the key there.
        assert.include(failure.hint, 'file')
        assert.include(failure.hint, 'secret-stores.writeTo')
        // The value never reaches an error, and the working store did not receive it behind the refusal.
        assert.notInclude(JSON.stringify(failure), sentinel)
        assert.deepStrictEqual((yield* kernel.invoke(secretsBackendNames, { backend: 'file' })).names, [])
      }),
    ),
  )
})

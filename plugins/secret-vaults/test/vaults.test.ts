import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { type Duration, Effect, FileSystem, Option, Path, Redacted, type Scope } from 'effect'
import type { VaultSettings } from '../src/settings.ts'
import { vaultBackend } from '../src/vault-backend.ts'
import { type VaultDefinition, type VaultId, vaults } from '../src/vaults.ts'
import { configureFake, fakeArgv, fakeVaults, lockFake } from './fake-vaults.ts'

/** The value no argv, output, error or span of a vault may contain. */
const sentinel = 'sk-vault-sentinel-never-print-9f31'

/** What each fake prints for `--version`: the probe appends it to the row's location. */
const versions = {
  'secret-cli': '2.7.0',
  op: '2.40.0',
  bw: '2026.9.1',
  pass: '1.7.4',
  doppler: '3.77.0',
} satisfies Readonly<Record<VaultId, string>>

/** The name the fake item answers to, and the per-alias config that points the backend at it. */
const mapping = (definition: VaultDefinition) =>
  definition.id === 'op'
    ? { name: 'op://notrecode/anthropic/api-key', settings: { items: { ANTHROPIC_API_KEY: 'op://notrecode/anthropic/api-key' } } }
    : { name: definition.id === 'pass' ? 'notrecode/ANTHROPIC_API_KEY' : 'ANTHROPIC_API_KEY', settings: { names: { ANTHROPIC_API_KEY: 'ANTHROPIC_API_KEY' } } }

const backendOf = (options: {
  readonly definition: VaultDefinition
  readonly env: Readonly<Record<string, string>>
  readonly settings?: VaultSettings
  readonly probeTtl?: Duration.Input
}) =>
  vaultBackend({
    definition: options.definition,
    platform: options.definition.platforms[0] ?? 'darwin',
    env: options.env,
    settings: options.settings,
    probeTtl: options.probeTtl,
  })

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), 10_000)

describe('a read-only vault backend', () => {
  for (const definition of vaults) {
    describe(definition.id, () => {
      live('detects its binary and version, reads a mapped alias, and never writes', () =>
        Effect.gen(function* () {
          const fake = yield* fakeVaults()
          const { name, settings } = mapping(definition)
          yield* configureFake(fake, { name, value: sentinel })
          const backend = yield* backendOf({ definition, env: fake.env, settings })

          const probe = yield* backend.probe
          assert.strictEqual(probe.state, 'ready', String(probe.next))
          assert.isNull(probe.next)
          assert.include(probe.location, versions[definition.id])

          const read = yield* backend.get('ANTHROPIC_API_KEY')
          assert.isTrue(Option.isSome(read), 'the mapped alias resolves')
          assert.strictEqual(Option.isSome(read) ? Redacted.value(read.value) : '', sentinel)
          assert.deepStrictEqual(yield* backend.names, ['ANTHROPIC_API_KEY'])
          // An alias the config does not map reads nothing and starts no read command.
          assert.isTrue(Option.isNone(yield* backend.get('UNMAPPED')))
          assert.notInclude(yield* fakeArgv(fake), 'UNMAPPED')

          // Read-only in v1: the vault stays the only writer, so the row is never a secrets.set target.
          assert.isUndefined(backend.set)
          assert.isUndefined(backend.remove)

          const argv = yield* fakeArgv(fake)
          assert.include(argv, '--version', 'detection asks the binary for its version')
          assert.include(argv, name, 'the read command names the mapped item')
          assert.notInclude(argv, sentinel, 'a value never reaches an argv')
          assert.notInclude(JSON.stringify({ probe, names: yield* backend.names }), sentinel)
        }),
      )

      live('reports locked with the exact unlock command, and refuses to read', () =>
        Effect.gen(function* () {
          const fake = yield* fakeVaults({ locked: true })
          const { name, settings } = mapping(definition)
          yield* configureFake(fake, { name, value: sentinel })
          const backend = yield* backendOf({ definition, env: fake.env, settings })

          const probe = yield* backend.probe
          assert.strictEqual(probe.state, 'locked')
          assert.strictEqual(probe.next, definition.unlock)
          assert.include(probe.location, versions[definition.id])

          const failure = yield* Effect.flip(backend.get('ANTHROPIC_API_KEY'))
          assert.strictEqual(failure._tag, 'SecretBackendFailure')
          assert.strictEqual(failure.hint, definition.unlock)
          assert.include(failure.message, 'locked')
          assert.notInclude(JSON.stringify(failure), sentinel)
        }),
      )

      live('unlocks live: the same backend reads once the vault is unlocked', () =>
        Effect.gen(function* () {
          const fake = yield* fakeVaults({ locked: true })
          const { name, settings } = mapping(definition)
          yield* configureFake(fake, { name, value: sentinel })
          // A zero window: every probe asks the CLI again, so the unlock shows at once.
          const backend = yield* backendOf({ definition, env: fake.env, settings, probeTtl: '0 millis' })
          assert.strictEqual((yield* backend.probe).state, 'locked')
          yield* lockFake(fake, false)
          assert.strictEqual((yield* backend.probe).state, 'ready')
          const read = yield* backend.get('ANTHROPIC_API_KEY')
          assert.isTrue(Option.isSome(read))
        }),
      )
    })
  }

  live('refuses a value longer than what is read, instead of handing on its end', () =>
    Effect.gen(function* () {
      const definition = vaults.find(vault => vault.binary === 'secret')
      if (definition === undefined) return yield* Effect.die('the secret vault is built in')
      const fake = yield* fakeVaults()
      const { name, settings } = mapping(definition)
      yield* configureFake(fake, { name, value: `${sentinel}${'a'.repeat(5_000_000)}` })
      const backend = yield* backendOf({ definition, env: fake.env, settings })

      const failure = yield* Effect.flip(backend.get('ANTHROPIC_API_KEY'))
      assert.include(failure.message, 'the value of ANTHROPIC_API_KEY')
      assert.include(String(failure.hint), 'store a shorter value')
      assert.notInclude(`${String(failure)} ${failure.message} ${String(failure.hint)}`, 'aaaa')
    }),
  )

  live('reports a missing CLI with the exact install command for its platform', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const empty = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-no-vaults-' })
      yield* Effect.forEach(
        vaults,
        definition =>
          Effect.forEach(['darwin', 'linux', 'win32'], platform =>
            Effect.gen(function* () {
              const backend = yield* vaultBackend({ definition, platform, env: { PATH: empty } })
              const probe = yield* backend.probe
              if (!definition.platforms.includes(platform)) {
                assert.strictEqual(probe.state, 'unsupported', `${definition.id} on ${platform}`)
                assert.strictEqual(probe.next, definition.unsupported)
                return
              }
              assert.strictEqual(probe.state, 'missing', `${definition.id} on ${platform}`)
              assert.strictEqual(probe.next, definition.install[platform], `${definition.id} on ${platform}`)
              assert.notInclude(String(probe.next), 'undefined')
            }),
          ),
        { concurrency: 1 },
      )
      // A read with no binary fails closed with the install command, never "nothing stored".
      const first = vaults[0]
      if (first === undefined) return yield* Effect.die('no vault rows')
      const absent = yield* vaultBackend({ definition: first, platform: 'darwin', env: { PATH: empty }, settings: mapping(first).settings })
      const failure = yield* Effect.flip(absent.get('ANTHROPIC_API_KEY'))
      assert.strictEqual(failure._tag, 'SecretBackendFailure')
      assert.include(failure.hint, 'nixapply')
      assert.notInclude(JSON.stringify(failure), sentinel)
      assert.strictEqual(yield* fs.exists(path.join(empty, 'store.json')), false)
    }),
  )
})

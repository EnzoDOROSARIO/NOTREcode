import { assert, describe, it } from '@effect/vitest'
import { Effect, Schema } from 'effect'
import { distributionProfile, UserProfileFile } from '../src/index.ts'

/**
 * tooling/composition/README.md, the CLI core split S2: a profile names each plugin by id, source and range. An install resolves the range
 * once and pins it in `plugins.lock.json`; a boot never reads it. The source says where an install fetches the plugin.
 */
const decode = (builtin: Readonly<Record<string, Schema.Json>>) =>
  Schema.decodeUnknownEffect(UserProfileFile)(
    { format: 'notrecode.profile', version: 1, name: 'fixture', config: { plugins: { builtin } } },
    { onExcessProperty: 'error', errors: 'all' },
  )

describe('a profile names its plugins by source and range', () => {
  it.effect('decodes each source form, with or without a range', () =>
    Effect.gen(function* () {
      const profile = yield* decode({
        threads: { source: 'notrecode:standard' },
        backlog: { source: 'notrecode:standard', version: '0.4.x', enabled: false },
        acme: { source: 'npm:@acme/notrecode-plugin', version: '^1.2.0' },
        forked: { source: 'github:acme/notrecode-forked#v2', version: '>=1.0.0 <2.0.0 || 3.x' },
        local: { source: 'workspace:' },
        plain: {},
      })
      assert.deepStrictEqual(profile.config?.plugins?.builtin?.['acme'], { source: 'npm:@acme/notrecode-plugin', version: '^1.2.0' })
      assert.strictEqual(profile.config?.plugins?.builtin?.['backlog']?.enabled, false)
    }),
  )

  it.effect('refuses a range with no source to resolve it against', () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(decode({ acme: { version: '^1.2.0' } }))
      assert.include(error.message, 'a version range needs a source')
    }),
  )

  it.effect('refuses a range that is not a semver range', () =>
    Effect.gen(function* () {
      for (const version of ['^^1', 'latest', '1.2.3.4', '>= ']) {
        const error = yield* Effect.flip(decode({ acme: { source: 'npm:acme', version } }))
        assert.include(error.message, 'expected a semver range', version)
      }
    }),
  )

  it.effect('refuses a source it cannot install from', () =>
    Effect.gen(function* () {
      for (const source of ['ftp://acme/x', 'notrecode:extras', 'npm:', 'github:acme']) {
        const error = yield* Effect.flip(decode({ acme: { source } }))
        assert.include(error.message, 'expected a plugin source', source)
      }
    }),
  )

  it('the distribution names every built-in it ships from the standard pack', () => {
    const builtin = distributionProfile.document.config?.plugins?.builtin ?? {}
    assert.isAbove(Object.keys(builtin).length, 50)
    assert.deepStrictEqual(
      Object.entries(builtin).filter(([, entry]) => entry.source !== 'notrecode:standard'),
      [],
    )
  })
})

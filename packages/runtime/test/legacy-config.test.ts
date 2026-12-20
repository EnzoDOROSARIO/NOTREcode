import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem } from 'effect'
import { loadConfig } from '../src/index.ts'
import { environment, platform, scratch } from './harness.ts'

/**
 * Owner 2026-12-14: after fleet, compute and federation became built-in entries (d01f656f), `notre serve --restart`
 * refused the home's config.json ("Expected no excess property — at ["fleet"]") and the update never took over.
 */
describe('a config written before fleet, compute and federation became built-in entries', () => {
  it.effect('starts with each value moved into plugins.builtin, and keeps the old file beside it', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const fs = yield* FileSystem.FileSystem
      yield* dirs.writeJson(dirs.installationFile, {
        fleet: { enabled: true, listen: { host: '100.64.0.1' }, compute: { enabled: true, idleTtlMs: 60_000, local: { enabled: true, homeRoot: '/tmp/m' } } },
        federation: { enabled: false, peerTimeoutMs: 5_000 },
        plugins: { builtin: { compute: { config: { idleTtlMs: 120_000 } } } },
      })
      const config = yield* loadConfig({ project: null }).pipe(Effect.provide(environment({ NOTRECODE_HOME: dirs.home })))
      assert.deepInclude(config.plugins.builtin['fleet'], { enabled: true, config: { listen: { host: '100.64.0.1' } } })
      // A value already set at the new place wins over the legacy one.
      assert.deepInclude(config.plugins.builtin['compute'], { enabled: true, config: { idleTtlMs: 120_000 } })
      assert.deepInclude(config.plugins.builtin['compute-local'], { enabled: true, config: { homeRoot: '/tmp/m' } })
      assert.deepInclude(config.plugins.builtin['federation'], { enabled: false, config: { peerTimeoutMs: 5_000 } })
      const written = JSON.parse(yield* fs.readFileString(dirs.installationFile))
      assert.notProperty(written, 'fleet')
      assert.notProperty(written, 'federation')
      assert.include(yield* fs.readFileString(`${dirs.installationFile}.before-builtin-entries.bak`), '"fleet"')
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )

  it.effect('moves an entry stored under a built-in former id to its current one, where a value already set wins', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const fs = yield* FileSystem.FileSystem
      yield* dirs.writeJson(dirs.installationFile, {
        plugins: {
          builtin: {
            discovery: { enabled: true, config: { publish: ['agent'], peers: ['http://127.0.0.1:7341'] } },
            'federation-discovery': { config: { peers: ['http://10.0.0.2:7341'] } },
          },
        },
      })
      const config = yield* loadConfig({ project: null }).pipe(Effect.provide(environment({ NOTRECODE_HOME: dirs.home })))
      assert.deepInclude(config.plugins.builtin['federation-discovery'], {
        enabled: true,
        config: { peers: ['http://10.0.0.2:7341'], publish: ['agent'] },
      })
      assert.notProperty(config.plugins.builtin, 'discovery')
      const written = JSON.parse(yield* fs.readFileString(dirs.installationFile))
      assert.notProperty(written.plugins.builtin, 'discovery')
      assert.include(yield* fs.readFileString(`${dirs.installationFile}.before-builtin-entries.bak`), '"discovery"')
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )
})

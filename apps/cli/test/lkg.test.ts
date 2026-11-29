import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { ConfigProvider, Effect, Layer, Option, Schema } from 'effect'
import { LkgData } from '../src/lkg/data.ts'
import { LkgStore, type LkgManifest } from '../src/lkg/store.ts'
import { runCliIn, scratch } from './harness.ts'

const manifest = (id: string, promotedAt: string): LkgManifest => ({
  schemaVersion: 1,
  id,
  version: '0.0.1',
  hash: `${id}hash`,
  builtAt: promotedAt,
  promotedAt,
  source: null,
  node: 'node',
  entries: { node: 'dist/mao.mjs', bun: null },
  migrations: [{ plugin: 'threads', id: '0001' }],
  checks: [],
})

const Settings = Schema.fromJsonString(Schema.Struct({ autoFallback: Schema.Boolean, keep: Schema.Number, gateTests: Schema.Array(Schema.String) }))

describe('mao lkg (in-process)', () => {
  it.effect('status, list and rollback on an empty store say how to pin a build', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dirs = yield* scratch
        const status = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['lkg', 'status'] })
        assert.strictEqual(status.exitCode, 0, status.stderr)
        assert.include(status.stdout, 'current    none · pin the working build with `mao lkg promote`')
        assert.include(status.stdout, 'autoFallback off')
        const json = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['lkg', 'status', '--json'] })
        assert.include(json.stdout, '"current": null')
        const rollback = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['lkg', 'rollback'] })
        assert.strictEqual(rollback.exitCode, 4)
        assert.include(rollback.failure?.hint ?? '', '`mao lkg list`')
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('config writes autoFallback, keep and gateTests, and refuses an out-of-range keep', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dirs = yield* scratch
        const run = (...args: ReadonlyArray<string>) => runCliIn({ home: dirs.home, project: dirs.project, args })
        assert.strictEqual((yield* run('lkg', 'config', '--auto-fallback', 'on', '--keep', '2', '--gate-tests', 'apps/cli/test/contract.test.ts')).exitCode, 0)
        const read = yield* run('lkg', 'config', '--json')
        assert.deepStrictEqual(yield* Schema.decodeUnknownEffect(Settings)(read.stdout), {
          autoFallback: true,
          keep: 2,
          gateTests: ['apps/cli/test/contract.test.ts'],
        })
        const bad = yield* run('lkg', 'config', '--keep', '0')
        assert.strictEqual(bad.exitCode, 2)
        assert.include(bad.failure?.hint ?? '', 'between 1 and 100')
        const cleared = yield* run('lkg', 'config', '--gate-tests', '', '--json')
        assert.deepStrictEqual((yield* Schema.decodeUnknownEffect(Settings)(cleared.stdout)).gateTests, [])
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('status names how old the current build is and the one command that goes back to the previous one', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dirs = yield* scratch
        const paths = yield* LkgStore.paths().pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: { MAOCODE_HOME: dirs.home } }))))
        yield* Effect.forEach(
          [
            ['older', '2026-01-01T00:00:00.000Z'],
            ['newer', '2026-01-02T00:00:00.000Z'],
          ] as const,
          ([id, promotedAt]) => LkgStore.writeManifest({ directory: `${paths.versions}/${id}`, manifest: manifest(id, promotedAt) }),
        )
        yield* LkgStore.setCurrent({ paths, id: 'newer' })
        const status = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['lkg', 'status'] })
        assert.strictEqual(status.exitCode, 0, status.stderr)
        // The age sits beside the absolute timestamp the JSON keeps, so a stale fallback is visible at a glance.
        assert.match(status.stdout, /current    newer · mao 0\.0\.1 · promoted 2026-01-02T00:00:00\.000Z \((now|\d+[smhd] ago)\)/u)
        // One command with its target: the previous build, not "work out which id to pass".
        assert.include(status.stdout, 'rollback   mao lkg rollback older')
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('prune keeps the newest versions and always the current one', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dirs = yield* scratch
        const paths = yield* LkgStore.paths().pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: { MAOCODE_HOME: dirs.home } }))))
        const ids = ['a', 'b', 'c', 'd']
        yield* Effect.forEach(ids, (id, index) =>
          LkgStore.writeManifest({ directory: `${paths.versions}/${id}`, manifest: manifest(id, `2026-01-0${index + 1}T00:00:00.000Z`) }),
        )
        // `a` is the oldest but current (a rollback), so it stays; the newest other one fills the second slot.
        const removed = yield* LkgStore.prune({ paths, keep: 2, current: 'a' })
        assert.deepStrictEqual([...removed].sort(), ['b', 'c'])
        assert.deepStrictEqual(
          (yield* LkgStore.listVersions(paths)).map(version => version.id),
          ['d', 'a'],
        )
        assert.isTrue(Option.isSome(LkgStore.findVersion({ versions: yield* LkgStore.listVersions(paths), id: 'd' })))
      }),
    ).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer))),
  )

  it('a build is older than the data only for plugins it knows', () => {
    const known = [
      { plugin: 'threads', id: '0001' },
      { plugin: 'runs', id: '0001' },
    ]
    const data = [
      { plugin: 'threads', id: '0001' },
      { plugin: 'threads', id: '0002' },
      { plugin: 'brand-new-plugin', id: '0001' },
    ]
    assert.deepStrictEqual(LkgData.migrationsNewerThan({ data, known }), [{ plugin: 'threads', id: '0002' }])
    assert.deepStrictEqual(LkgData.dataWarning({ manifest: manifest('x', '2026-01-01T00:00:00.000Z'), data: known }), [])
    assert.include(LkgData.dataWarning({ manifest: manifest('x', '2026-01-01T00:00:00.000Z'), data }).join('\n'), 'threads/0002')
  })
})

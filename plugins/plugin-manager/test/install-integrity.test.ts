import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { Lockfile, pluginsInstall } from '../src/contracts.ts'
import { scratch, session, writeGreeter } from './harness.ts'

// Each test boots a runtime (SQLite, built-ins, the plugin host) and imports plugin modules from disk: seconds, not milliseconds.
const boots = 30_000

/**
 * A registry publishes an integrity with each release (marketplace-plan D12), and until now nothing checked it
 * (registries.md R5): a registry could list one hash and serve another tree. `plugins.install` takes the published hash
 * and refuses a tree that does not match before the lockfile changes.
 */
const install = (source: string, expectedIntegrity?: string) =>
  Effect.flatMap(Effect.service(Kernel), kernel =>
    kernel.invoke(pluginsInstall, expectedIntegrity === undefined ? { source, grant: ['trusted'] } : { source, grant: ['trusted'], expectedIntegrity }),
  )

const lockOf = Effect.gen(function* () {
  const dirs = yield* scratch
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path

  return { dirs, fs, path, file: path.join(dirs.home, 'plugins.lock.json') }
})

describe('install integrity', () => {
  it.live(
    'installs when the fetched tree matches the hash its registry published, and refuses silently different bytes',
    () =>
      Effect.gen(function* () {
        const { dirs, fs, path, file } = yield* lockOf
        const source = path.join(dirs.sources, 'greeter')
        yield* writeGreeter({ directory: source })
        yield* session({
          home: dirs.home,
          use: Effect.gen(function* () {
            const first = yield* install(source)
            const published = first.lock.integrity
            const before = yield* fs.readFileString(file)

            // A registry that published another hash: refused, and the lockfile is exactly what it was.
            const wrong = yield* Effect.flip(install(source, 'sha256-0000000000000000000000000000000000000000000000000000000000000000'))
            assert.include(wrong.message, 'but the registry published')
            assert.strictEqual(yield* fs.readFileString(file), before)

            // The hash the registry published: the same install succeeds, and the lockfile keeps that integrity.
            const again = yield* install(source, published)
            assert.strictEqual(again.lock.integrity, published)
            const lock = Schema.decodeUnknownSync(Lockfile)(JSON.parse(yield* fs.readFileString(file)))
            assert.strictEqual(lock.plugins['greeter']?.integrity, published)

            // The source changed under the same address (a republished package, a moved tag): the old hash refuses.
            yield* fs.writeFileString(path.join(source, 'CHANGED.md'), 'not what was indexed')
            const changed = yield* Effect.flip(install(source, published))
            assert.include(changed.message, 'but the registry published')
            assert.strictEqual(
              Schema.decodeUnknownSync(Lockfile)(JSON.parse(yield* fs.readFileString(file))).plugins['greeter']?.integrity,
              published,
              'a refused install leaves the lockfile alone',
            )
          }),
        })
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    boots,
  )
})

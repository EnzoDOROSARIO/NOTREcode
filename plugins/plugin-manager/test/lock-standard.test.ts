import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import type { Lockfile } from '../src/contracts.ts'
import { Store } from '../src/store.ts'

/**
 * tooling/composition/README.md, the CLI core split S2: a first-party plugin is pinned in `plugins.lock.json` like any other, with the
 * standard pack as its source, so one lock describes everything a boot loads.
 */
describe('a lock entry from the standard pack', () => {
  it.effect('is written and read back next to an npm entry', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const file = path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'notre-lock-' }), 'plugins.lock.json')
      const lock: Lockfile = {
        lockfileVersion: 1,
        plugins: {
          threads: {
            source: { _tag: 'Standard', package: '@notrecode/threads' },
            resolved: { version: '0.0.3' },
            integrity: 'sha256-0123456789abcdef',
            version: '0.3.0',
            entry: 'threads/index.mjs',
          },
          acme: {
            source: { _tag: 'Npm', spec: '@acme/plugin@^1.2.0' },
            resolved: { version: '1.2.4' },
            integrity: 'sha256-fedcba',
            version: '1.2.4',
            entry: 'index.ts',
          },
        },
      }
      yield* Store.writeLock(file, lock)
      const read = yield* Store.readLock(file)
      assert.deepStrictEqual(read.plugins['threads']?.source, { _tag: 'Standard', package: '@notrecode/threads' })
      assert.deepStrictEqual(Object.keys(read.plugins), ['acme', 'threads'])
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})

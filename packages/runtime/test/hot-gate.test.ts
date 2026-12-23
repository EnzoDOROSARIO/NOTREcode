import { assert, describe, it } from '@effect/vitest'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Effect, FileSystem, Path, Record, Ref } from 'effect'
import { makeHotGate } from '../src/hot-gate.ts'

const manifest = (name: string, exports: Readonly<Record<string, string>>) => JSON.stringify({ name, type: 'module', exports })

/**
 * A checkout in miniature: `coordinator` loads its plugin by its own name (as `plugins/fleet` does), `shared` has a
 * contract `reader` imports by name, `reader` imports only a type of `quiet`, and nothing else reaches across packages.
 */
const checkout = {
  'apps/cli/package.json': manifest('@scratch/cli', {}),
  'apps/cli/src/main.ts': "import '@scratch/kernel'\n",
  'packages/kernel/package.json': manifest('@scratch/kernel', { '.': './src/kernel.ts' }),
  'packages/kernel/src/kernel.ts': 'export {}\n',
  'plugins/coordinator/package.json': manifest('@scratch/coordinator', { './builtin': './src/builtin.ts', './plugin': './src/plugin.ts' }),
  'plugins/coordinator/src/builtin.ts': "export const load = () => import('@scratch/coordinator/plugin')\n",
  'plugins/coordinator/src/plugin.ts': "export * from './lease.ts'\n",
  'plugins/coordinator/src/lease.ts': 'export const lease = 1\n',
  'plugins/shared/package.json': manifest('@scratch/shared', { './builtin': './src/builtin.ts', './*': './src/*.ts' }),
  'plugins/shared/src/builtin.ts': "export * from './contracts.ts'\nexport * from './setup.ts'\n",
  'plugins/shared/src/contracts.ts': "export * from './ids.ts'\n",
  'plugins/shared/src/ids.ts': 'export const id = 1\n',
  'plugins/shared/src/setup.ts': 'export const setup = 1\n',
  'plugins/shared/src/shared.test.ts': 'export {}\n',
  'plugins/reader/package.json': manifest('@scratch/reader', { './builtin': './src/builtin.ts' }),
  'plugins/reader/src/builtin.ts':
    "import { id } from '@scratch/shared/contracts'\nimport type { Quiet } from '@scratch/quiet/quiet'\nexport const read = id\n",
  'plugins/quiet/package.json': manifest('@scratch/quiet', { './builtin': './src/quiet.ts', './quiet': './src/quiet.ts' }),
  'plugins/quiet/src/quiet.ts': 'export type Quiet = 1\n',
  'apps/web/package.json': manifest('@scratch/web', {}),
  'apps/web/src/base.css': '',
  'apps/web/src/root.ts': 'export {}\n',
}

const scratchCheckout = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped()
  yield* Effect.forEach(
    Record.toEntries(checkout),
    ([file, text]) =>
      Effect.andThen(fs.makeDirectory(path.dirname(path.join(root, file)), { recursive: true }), fs.writeFileString(path.join(root, file), text)),
    { discard: true },
  )

  return root
})

describe('the --hot watcher gate an update holds', () => {
  it.effect('hands the release decision to the watcher once per hold', () =>
    Effect.gen(function* () {
      const gate = yield* makeHotGate
      const releases = yield* Ref.make<ReadonlyArray<boolean>>([])
      yield* gate.onRelease(input => Ref.update(releases, seen => [...seen, input.reload]))
      assert.isFalse(yield* gate.held)
      yield* gate.release({ reload: true })
      assert.deepStrictEqual(yield* Ref.get(releases), [], 'a release with no hold reached the watcher')
      yield* gate.hold
      assert.isTrue(yield* gate.held)
      yield* gate.release({ reload: true })
      // The update's own `ensuring` releases again after an in-place serve: the second call must not drop or replay anything.
      yield* gate.release({ reload: false })
      assert.isFalse(yield* gate.held)
      assert.deepStrictEqual(yield* Ref.get(releases), [true])
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('covers a file only when a hot watcher watches its directory (plugin dirs: source files only)', () =>
    Effect.gen(function* () {
      const gate = yield* makeHotGate
      const root = yield* scratchCheckout
      assert.isFalse(yield* gate.covers({ root, files: ['plugins/shared/src/setup.ts'] }), 'nothing watched yet')
      yield* gate.watch({ directories: [`${root}/plugins/shared/src`], sourceFiles: true })
      assert.isTrue(yield* gate.covers({ root, files: ['plugins/shared/src/setup.ts'] }))
      assert.isFalse(yield* gate.covers({ root, files: ['plugins/shared/src/shared.test.ts'] }), 'a test is not served')
      assert.isFalse(yield* gate.covers({ root, files: ['plugins/quiet/src/quiet.ts'] }), 'another package')
      yield* gate.watch({ directories: [`${root}/apps/web/src`], sourceFiles: false })
      assert.isTrue(yield* gate.covers({ root, files: ['plugins/shared/src/setup.ts', 'apps/web/src/root.ts'] }), 'plugin and web sources both watched')
      assert.isTrue(yield* gate.covers({ root, files: ['apps/web/src/base.css'] }), 'web sources are not only TS')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('does not cover a file another package of the server holds: its reload would leave that copy running', () =>
    Effect.gen(function* () {
      const gate = yield* makeHotGate
      const fs = yield* FileSystem.FileSystem
      const root = yield* scratchCheckout
      yield* gate.watch({ directories: ['shared', 'reader', 'quiet', 'coordinator'].map(name => `${root}/plugins/${name}/src`), sourceFiles: true })
      const covers = (...files: ReadonlyArray<string>) => gate.covers({ root, files: files.map(file => `plugins/${file}`) })
      assert.isFalse(yield* covers('shared/src/contracts.ts'), 'the contract the reader imports by name')
      assert.isFalse(yield* covers('shared/src/ids.ts'), 'a file that contract imports')
      assert.isFalse(yield* covers('shared/src/setup.ts', 'shared/src/ids.ts'), 'one held file is enough')
      assert.isTrue(yield* covers('shared/src/setup.ts'), "the same package's own file still reloads")
      assert.isTrue(yield* covers('coordinator/src/lease.ts'), 'a package that imports itself by name holds nothing against itself')
      assert.isTrue(yield* covers('quiet/src/quiet.ts'), 'an `import type` loads nothing')
      assert.isTrue(yield* covers('reader/src/builtin.ts'))

      yield* fs.writeFileString(`${root}/plugins/reader/package.json`, '{')
      assert.isFalse(yield* covers('shared/src/setup.ts'), 'imports that cannot be read prove nothing')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})

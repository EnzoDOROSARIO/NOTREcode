import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@notrecode/kernel/kernel-service'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Effect, FileSystem, Path } from 'effect'
import { pluginsCreate, pluginsPermissions } from '../src/contracts.ts'
import { allowUnenforcedNetwork, scratch, session } from './harness.ts'

/** Spawns vitest on the scaffold (a real Node process with its own module graph): seconds, not milliseconds. */
const spawnsVitest = 60_000

describe('plugins.create', () => {
  it.live(
    'scaffolds a plugin into the project plugin directory, runs its test, activates it live and keeps it across a restart',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const dirs = yield* scratch
        yield* allowUnenforcedNetwork(dirs.home)
        const profile = { project: dirs.project }
        const created = yield* session({
          home: dirs.home,
          profile,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const result = yield* kernel.invoke(pluginsCreate, { id: 'notes-demo', description: 'Demo notes.', activate: true })
            const answer = yield* kernel.invokeEncoded('notes-demo.hello', { name: 'Ada' })
            const permissions = yield* kernel.invoke(pluginsPermissions, { id: 'notes-demo' })

            return { result, answer, permissions }
          }),
        })
        const directory = path.join(dirs.project, '.notrecode', 'plugins', 'notes-demo')
        assert.strictEqual(created.result.directory, directory)
        assert.strictEqual(created.result.operation, 'notes-demo.hello')
        assert.deepStrictEqual(created.result.files.map(file => path.relative(directory, file)).sort(), [
          'README.md',
          'notrecode.plugin.json',
          'package.json',
          'src/contract.ts',
          'src/impl.ts',
          'src/plugin.ts',
          'test/notes-demo.test.ts',
        ])
        assert.deepInclude(created.result.tests, { passed: true, exitCode: 0 }, created.result.tests?.output)
        assert.deepInclude(created.result.activated, { id: 'notes-demo', version: '0.1.0' })
        assert.include(created.result.activated?.generation.added ?? [], 'notes-demo')
        assert.deepStrictEqual(created.answer, { greeting: 'Hello, Ada!' })
        assert.deepStrictEqual(created.result.activated?.lock.grant, [], 'activation grants what the manifest declares, not trusted')
        assert.deepStrictEqual(
          created.permissions.map(entry => [entry.id, entry.tier]),
          [['notes-demo', 'isolated']],
        )
        assert.notInclude(created.result.next, '--grant trusted')
        assert.include(created.result.next, 'notre plugins update notes-demo')
        assert.isTrue(yield* fs.exists(path.join(dirs.home, 'plugins', 'notes-demo', 'notes-demo.plugin.ts')), 'installed through the plugin manager')

        const restarted = yield* session({
          home: dirs.home,
          profile,
          use: Effect.flatMap(Kernel, kernel => kernel.invokeEncoded('notes-demo.hello', { name: 'Bo' })),
        })
        assert.deepStrictEqual(restarted, { greeting: 'Hello, Bo!' })
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    spawnsVitest,
  )

  it.live('without activate it only scaffolds and tests; a non-empty directory is refused', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const dirs = yield* scratch
      yield* allowUnenforcedNetwork(dirs.home)
      const directory = path.join(dirs.sources, 'kept')
      yield* fs.makeDirectory(directory, { recursive: true })
      yield* fs.writeFileString(path.join(directory, 'mine.txt'), 'do not overwrite')
      const outcome = yield* session({
        home: dirs.home,
        use: Effect.gen(function* () {
          const kernel = yield* Kernel
          const created = yield* kernel.invoke(pluginsCreate, { id: 'quiet', test: false, directory: path.join(dirs.sources, 'quiet') })
          const refused = yield* Effect.flip(kernel.invoke(pluginsCreate, { id: 'kept', test: false, directory }))
          const operations = (yield* kernel.operations).map(operation => operation.id)

          return { created, refused, operations }
        }),
      })
      assert.isNull(outcome.created.tests)
      assert.isNull(outcome.created.activated)
      assert.include(outcome.created.next, 'notre plugins install')
      assert.notInclude(outcome.operations, 'quiet.hello', 'nothing is loaded until it is activated')
      assert.include(outcome.refused.message, 'already exists and is not empty')
      assert.strictEqual(yield* fs.readFileString(path.join(directory, 'mine.txt')), 'do not overwrite')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})

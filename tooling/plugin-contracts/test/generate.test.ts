import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, type Scope } from 'effect'
import { contractLoadersFile, contractLoadersOf, contractModules, renderContractLoaders, validateContractModules } from '../generate.ts'

const root = new URL('../../../', import.meta.url)

/** A tree holding the three manifests a row is checked against, and one plugin's contract module. */
const tree = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-contracts-' })
  yield* fs.makeDirectory(path.join(scratch, 'packages/runtime'), { recursive: true })
  yield* fs.makeDirectory(path.join(scratch, 'apps/cli'), { recursive: true })
  yield* fs.makeDirectory(path.join(scratch, 'plugins/threads/src'), { recursive: true })
  yield* fs.writeFileString(path.join(scratch, 'packages/runtime/distribution.json'), JSON.stringify({ packages: ['@notrecode/threads'] }))
  yield* fs.writeFileString(
    path.join(scratch, 'apps/cli/package.json'),
    JSON.stringify({ name: '@notrecode/cli', dependencies: { '@notrecode/threads': 'workspace:*' } }),
  )
  yield* fs.writeFileString(
    path.join(scratch, 'plugins/threads/package.json'),
    JSON.stringify({ name: '@notrecode/threads', exports: { '.': './src/index.ts', './contracts': './src/contracts.ts' } }),
  )
  yield* fs.writeFileString(path.join(scratch, 'plugins/threads/src/contracts.ts'), 'export const operations = []\n')

  return scratch
})

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie))

describe('the contract table', () => {
  live('the file on disk is what the generator writes, one lazy row per module', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const project = yield* path.fromFileUrl(root)
      assert.strictEqual(yield* fs.readFileString(path.join(project, contractLoadersFile)), yield* contractLoadersOf(project))
      assert.strictEqual(
        renderContractLoaders(contractModules)
          .split('\n')
          .filter(line => line.startsWith('  { package:')).length,
        contractModules.length,
      )
      for (const line of renderContractLoaders(contractModules)
        .split('\n')
        .filter(line => line.startsWith('  { package:')))
        assert.match(line, /operations: \(\) => import\('@notrecode\/[a-z0-9-]+\/[a-z/-]+'\)\.then\(module =>/, `${line} is not a lazy row`)
    }),
  )

  live('a row naming a package the distribution does not ship is refused', () =>
    Effect.gen(function* () {
      const scratch = yield* tree
      const rejected = yield* Effect.flip(validateContractModules(scratch, [{ package: '@notrecode/gw20-missing', subpath: 'contracts' }]))
      assert.include(rejected.message, '@notrecode/gw20-missing, which packages/runtime/distribution.json does not ship')
      assert.include('hint' in rejected ? rejected.hint : '', 'drop its row')
    }),
  )

  live('a row naming a package the CLI does not declare is refused', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const scratch = yield* tree
      yield* fs.writeFileString(path.join(scratch, 'apps/cli/package.json'), JSON.stringify({ name: '@notrecode/cli', dependencies: {} }))
      const rejected = yield* Effect.flip(validateContractModules(scratch, [{ package: '@notrecode/threads', subpath: 'contracts' }]))
      assert.include(rejected.message, '@notrecode/threads, which apps/cli/package.json does not declare')
      assert.include('hint' in rejected ? rejected.hint : '', 'apps/cli/package.json')
    }),
  )

  live('a row reading an export its module does not have is refused', () =>
    Effect.gen(function* () {
      const scratch = yield* tree
      const rejected = yield* Effect.flip(
        validateContractModules(scratch, [{ package: '@notrecode/threads', subpath: 'contracts', array: 'processOperations' }]),
      )
      assert.include(rejected.message, 'does not export `processOperations`')
      assert.include('hint' in rejected ? rejected.hint : '', 'src/contracts.ts')
      // The row the tree can carry is written, so the same tree is the positive case.
      yield* validateContractModules(scratch, [{ package: '@notrecode/threads', subpath: 'contracts' }])
    }),
  )
})

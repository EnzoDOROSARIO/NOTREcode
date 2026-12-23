import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { WorkspaceGraph } from '../cycles.ts'
import { WorkspaceUsage } from '../unused.ts'

const scanned = (name: string, directory: string, dependencies: ReadonlyArray<string>, sources: ReadonlyArray<string>) => ({
  name,
  directory,
  dependencies,
  sources,
})

describe('unused workspace dependencies', () => {
  it('a dependency no source names is unused; a specifier, a subpath or a path into its directory counts as a use', () => {
    const packages = [
      scanned('@x/kernel', 'packages/kernel', [], []),
      scanned('@x/cli', 'apps/cli', [], []),
      scanned('@x/threads', 'plugins/threads', [], []),
      scanned('@x/store', 'plugins/store', ['@x/kernel', '@x/threads'], [`import { a } from '@x/threads/contracts'`]),
      scanned('@x/docs', 'docs', ['@x/cli', '@x/kernel'], [`spawn(path.join(repo, 'apps/cli/src/main.ts'))`, `import { b } from "@x/kernel"`]),
    ]
    assert.deepStrictEqual(WorkspaceUsage.unused(packages), [{ from: '@x/store', to: '@x/kernel' }])
  })

  it('a nested test package linking its parent is the convention, not a finding', () => {
    const packages = [scanned('@x/goals', 'plugins/goals', [], []), scanned('@x/goals-test', 'plugins/goals/test', ['@x/goals'], [`import '../src/index.ts'`])]
    assert.deepStrictEqual(WorkspaceUsage.unused(packages), [])
  })

  it.effect('the scan reads a package’s sources but not a nested workspace package’s, node_modules or a dot directory', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped()
      const write = (file: string, text: string) =>
        Effect.flatMap(fs.makeDirectory(path.dirname(path.join(root, file)), { recursive: true }), () => fs.writeFileString(path.join(root, file), text))
      yield* write('pnpm-workspace.yaml', "packages:\n  - 'plugins/*'\n  - 'plugins/*/test'\n")
      yield* write('plugins/a/package.json', JSON.stringify({ name: '@x/a', dependencies: { '@x/b': 'workspace:*', '@x/c': 'workspace:*' } }))
      yield* write('plugins/a/src/index.ts', `export * from '@x/b'`)
      yield* write('plugins/a/node_modules/dep/index.js', `require('@x/c')`)
      yield* write('plugins/a/.tmp/bundle/chunk.js', `require('@x/c')`)
      yield* write('plugins/a/test/package.json', JSON.stringify({ name: '@x/a-test', devDependencies: { '@x/a': 'workspace:*' } }))
      yield* write('plugins/a/test/a.test.ts', `import '@x/c'`)
      yield* write('plugins/b/package.json', JSON.stringify({ name: '@x/b' }))
      yield* write('plugins/c/package.json', JSON.stringify({ name: '@x/c' }))
      const packages = yield* WorkspaceGraph.load(root)
      assert.deepStrictEqual(WorkspaceUsage.unused(yield* WorkspaceUsage.scan({ root, packages })), [{ from: '@x/a', to: '@x/c' }])
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})

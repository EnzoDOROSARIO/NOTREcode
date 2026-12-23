import { assert, describe, it } from '@effect/vitest'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Effect, FileSystem, Path } from 'effect'
import { makeModuleGraph, type ModuleGraph } from '../src/index.ts'

/** The answer behind an entry that loads its plugin by the package's own name, as `plugins/fleet/src/builtin.ts` does. */
const answerOf = (graph: ModuleGraph, entry: string) =>
  Effect.gen(function* () {
    const { load } = yield* graph.import(entry)
    assert.isFunction(load)
    if (typeof load !== 'function') return undefined
    const loaded: { readonly answer?: number } = yield* Effect.promise(async () => load())

    return loaded.answer
  })

describe('a package that imports itself by name', () => {
  it.live('is re-read from disk after an edit', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped())
      const cacheDir = yield* fs.makeTempDirectoryScoped()
      const entry = path.join(root, 'src', 'builtin.ts')
      const deep = path.join(root, 'src', 'deep.ts')
      yield* fs.makeDirectory(path.join(root, 'src'))
      yield* fs.writeFileString(
        path.join(root, 'package.json'),
        JSON.stringify({ name: '@scratch/self', type: 'module', exports: { './builtin': './src/builtin.ts', './plugin': './src/plugin.ts' } }),
      )
      yield* fs.writeFileString(entry, "export const load = () => import('@scratch/self/plugin')\n")
      yield* fs.writeFileString(path.join(root, 'src', 'plugin.ts'), "export { answer } from './deep.ts'\n")
      yield* fs.writeFileString(deep, 'export const answer = 1\n')

      const graph = yield* makeModuleGraph({ root, cacheDir, externalPackages: true })
      assert.strictEqual(yield* answerOf(graph, entry), 1)
      yield* fs.writeFileString(deep, 'export const answer = 2\n')
      yield* graph.invalidate
      assert.strictEqual(yield* answerOf(graph, entry), 2, 'the reload answers from the file as saved')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})

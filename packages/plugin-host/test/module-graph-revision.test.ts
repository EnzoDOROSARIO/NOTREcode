import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { makeModuleGraph } from '../src/index.ts'

describe('a graph that reads one revision', () => {
  it.live('loads a late import as that revision holds it, after the file was edited or removed on disk', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped())
      const cacheDir = yield* fs.makeTempDirectoryScoped()
      const entry = path.join(root, 'entry.ts')
      const files = new Map([
        [entry, "export const edited = () => import('./edited.ts')\nexport const removed = () => import('./removed.ts')\n"],
        [path.join(root, 'edited.ts'), "export { answer } from './deep.ts'\n"],
        [path.join(root, 'removed.ts'), "export { answer } from './removed-deep.ts'\n"],
        [path.join(root, 'removed-deep.ts'), "export const answer: string = 'revision'\n"],
        [path.join(root, 'deep.ts'), "export const answer: string = 'revision'\n"],
      ])
      for (const [file, text] of files) yield* fs.writeFileString(file, text)
      const graph = yield* makeModuleGraph({
        root,
        cacheDir,
        externalPackages: true,
        revision: () => ({ has: file => files.has(file), textOf: file => files.get(file) ?? '' }),
      })
      const loaded = yield* graph.import(entry)
      yield* fs.writeFileString(path.join(root, 'deep.ts'), "export const answer = 'disk'\n")
      yield* fs.remove(path.join(root, 'removed.ts'))
      yield* fs.remove(path.join(root, 'removed-deep.ts'))
      for (const name of ['edited', 'removed']) {
        const load = loaded[name]
        assert.isFunction(load)
        if (typeof load !== 'function') return
        const late: { readonly answer?: string } = yield* Effect.promise(async () => load())
        assert.strictEqual(late.answer, 'revision', name)
      }
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})

import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { makeModuleGraph } from '../src/index.ts'
import { platform } from './workspace.ts'

/** A module like a built-in plugin's: one registry through `processState`, one plain module-level Map. */
const stateModule = (edit: number) => `import { processState } from '@notrecode/kernel/process-state'

export const edit = ${edit}
export const kept = processState({ key: 'plugin-host/test/process-state#kept', make: () => new Map<string, string>() })
export const plain = new Map<string, string>()
`

describe('process state across a hot reload', () => {
  it.live('a module imported afresh, the way notre serve reloads a built-in, reads the state the first copy made', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const runtime = path.join(import.meta.dirname, '..', '.runtime')
      yield* fs.makeDirectory(runtime, { recursive: true })
      const root = yield* fs.makeTempDirectory({ directory: runtime })
      yield* Effect.addFinalizer(() => Effect.ignore(fs.remove(root, { recursive: true })))
      const file = path.join(root, 'state.ts')
      yield* fs.writeFileString(file, stateModule(1))
      const graph = yield* makeModuleGraph({ root, cacheDir: path.join(root, 'cache'), externalPackages: true })

      const first = yield* graph.import(file)
      assert.instanceOf(first.kept, Map)
      assert.instanceOf(first.plain, Map)
      if (!(first.kept instanceof Map) || !(first.plain instanceof Map)) return
      first.kept.set('run', 'r1')
      first.plain.set('run', 'r1')

      yield* fs.writeFileString(file, stateModule(2))
      yield* graph.invalidate
      const second = yield* graph.import(file)
      assert.strictEqual(second.edit, 2, 'the second import runs the edited file')
      assert.notStrictEqual(second.plain, first.plain, 'a fresh copy of the module')
      assert.instanceOf(second.plain, Map)
      assert.instanceOf(second.kept, Map)
      if (!(second.plain instanceof Map) || !(second.kept instanceof Map)) return
      assert.isFalse(second.plain.has('run'), 'a plain module-level Map starts empty in the fresh copy')
      assert.strictEqual(second.kept, first.kept)
      assert.strictEqual(second.kept.get('run'), 'r1')
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )
})

import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { supervisorBuild, supervisorSources } from '../src/supervisor/build.ts'

/** Relative imports of one module, resolved against the supervisor directory the sources list is relative to. */
const relativeImports = (text: string): ReadonlyArray<string> =>
  [...text.matchAll(/^import [^;]*? from '(\.{1,2}\/[^']+)'/gmu)].flatMap(match => match[1] ?? [])

describe('the supervisor build id', () => {
  it.effect('hashes exactly the modules a supervisor runs: the daemon and its relative import closure', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const directory = yield* path.fromFileUrl(new URL('../src/supervisor/', import.meta.url))
      const seen = new Set<string>()
      const visit = (file: string): Effect.Effect<void, unknown> =>
        Effect.gen(function* () {
          const relative = `./${path.relative(directory, file)}`.replace('./../', '../')
          if (seen.has(relative)) return
          seen.add(relative)
          const text = yield* fs.readFileString(file)
          yield* Effect.forEach(relativeImports(text), each => visit(path.resolve(path.dirname(file), each)), { discard: true })
        })
      yield* visit(path.join(directory, 'daemon.ts'))
      assert.deepStrictEqual([...seen].toSorted(), [...supervisorSources].toSorted())
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('names a source checkout by its supervisor code, the same on every read', () =>
    Effect.gen(function* () {
      const first = yield* supervisorBuild
      assert.match(first, /^source-[\da-f]{16}$/u)
      assert.strictEqual(yield* supervisorBuild, first)
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})

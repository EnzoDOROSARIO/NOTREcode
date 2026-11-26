import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, type Scope } from 'effect'
import { runCliIn, scratch, type Scratch } from './harness.ts'

/** The installation home as bytes: sorted `relative:hex`, so a help call either changed something or it did not. */
const snapshot = (directory: string): Effect.Effect<ReadonlyArray<string>, unknown, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const walk = (current: string): Effect.Effect<ReadonlyArray<string>, unknown, FileSystem.FileSystem | Path.Path> =>
      Effect.gen(function* () {
        const entries = (yield* fs.readDirectory(current)).sort()
        const parts = yield* Effect.forEach(
          entries,
          name => {
            const file = path.join(current, name)
            return Effect.flatMap(fs.stat(file), info =>
              info.type === 'Directory'
                ? walk(file)
                : Effect.map(fs.readFile(file), bytes => [
                    `${path.relative(directory, file)}:${Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')}`,
                  ]),
            )
          },
          { concurrency: 'unbounded' },
        )
        return parts.flat()
      })
    return yield* walk(directory)
  })

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), 60_000)

const mao = (dirs: Scratch, args: ReadonlyArray<string>) => runCliIn({ home: dirs.home, project: dirs.project, args })

describe('mao --help boots nothing and writes nothing', () => {
  live('a hand-written command prints from the command table and leaves a fresh home byte-identical', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const before = yield* snapshot(dirs.home)
      const helped = yield* mao(dirs, ['serve', '--help'])
      assert.isTrue(helped.success, helped.output)
      assert.include(helped.stdout, 'USAGE')
      assert.include(helped.stdout, 'mao serve')
      assert.notInclude(helped.stderr, 'not loaded', 'help is not a boot: no plugin warning on stderr')
      assert.deepStrictEqual(yield* snapshot(dirs.home), before, 'the home is byte-identical: no cache, no config, no database')
    }),
  )

  live('a generated command prints from the cached manifest, with no write and no new database', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      // One generated command writes the manifest (and the database a runtime boot needs); help then reads it as is.
      const warmed = yield* mao(dirs, ['health', 'list', '--json'])
      assert.isTrue(warmed.success, warmed.output)
      const afterWarm = yield* snapshot(dirs.home)
      assert.isNotEmpty(afterWarm, 'the warm command wrote the manifest')

      const helped = yield* mao(dirs, ['health', 'list', '--help'])
      assert.isTrue(helped.success, helped.output)
      assert.include(helped.stdout, 'USAGE')
      assert.include(helped.stdout, 'health list')
      assert.deepStrictEqual(yield* snapshot(dirs.home), afterWarm, 'help wrote nothing at all')

      const groupHelp = yield* mao(dirs, ['health', '--help'])
      assert.isTrue(groupHelp.success, groupHelp.output)
      assert.include(groupHelp.stdout, 'list')
      assert.deepStrictEqual(yield* snapshot(dirs.home), afterWarm)
    }),
  )
})

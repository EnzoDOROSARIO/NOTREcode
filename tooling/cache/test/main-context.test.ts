import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/**
 * Every gate step asks `tooling/cache/main.ts` first and falls back to the plain command when it fails, so a cache
 * entry point that dies building its context costs nothing visible but every hit: 2026-12-12 to 12-13, 77 gates in a
 * row reported `cache hits 0` behind `ReferenceError: remoteStores is not defined`. The entry point is not in the
 * typecheck's include list, so only running it proves it builds.
 */
const repoRoot = new URL('../../..', import.meta.url).pathname

describe('tooling/cache/main.ts', () => {
  it.effect(
    'builds its context and prints a task key',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const home = yield* fs.makeTempDirectoryScoped()
          const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
          const handle = yield* spawner.spawn(
            ChildProcess.make('node', ['tooling/cache/main.ts', 'key', 'fmt-check'], {
              cwd: repoRoot,
              stdin: 'ignore',
              extendEnv: true,
              env: { HOME: home, NOTRECODE_CACHE_DIR: path.join(home, 'cache'), NOTRECODE_CACHE_URLS: '', NOTRECODE_CACHE_TOKEN: '' },
            }),
          )
          const [stdout, stderr] = yield* Effect.all([Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))], {
            concurrency: 2,
          })
          const code = yield* handle.exitCode
          assert.notInclude(stdout + stderr, 'ReferenceError')
          assert.strictEqual(code, 0, stdout + stderr)
          assert.include(stdout, '"task":"fmt-check"')
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    // One `node` start that imports the cache's whole module graph.
    30_000,
  )
})

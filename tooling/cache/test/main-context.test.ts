import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/**
 * Every gate step asks `tooling/cache/main.ts` first and falls back to the plain command when it fails, so a cache
 * entry point that dies building its context costs nothing visible but every hit: 2026-12-12 to 12-13, 77 gates in a
 * row reported `cache hits 0` behind `ReferenceError: remoteStores is not defined`.
 */
const repoRoot = new URL('../../..', import.meta.url).pathname

/** One `node` start that imports the cache's whole module graph, on a home that holds nothing. */
const run = (args: ReadonlyArray<string>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const home = yield* fs.makeTempDirectoryScoped()
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const handle = yield* spawner.spawn(
        ChildProcess.make('node', ['tooling/cache/main.ts', ...args], {
          cwd: repoRoot,
          stdin: 'ignore',
          extendEnv: true,
          env: {
            HOME: home,
            NOTRECODE_CACHE_DIR: path.join(home, 'cache'),
            NOTRECODE_CACHE_URLS: '',
            NOTRECODE_CACHE_TOKEN: '',
            NOTRECODE_CACHE_SIGNER_FILE: '',
          },
        }),
      )
      const [stdout, stderr] = yield* Effect.all([Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))], {
        concurrency: 2,
      })

      return { code: Number(yield* handle.exitCode), stdout, output: stdout + stderr }
    }),
  ).pipe(Effect.provide(NodeServices.layer))

describe('tooling/cache/main.ts', () => {
  it.effect(
    'builds its context and prints a task key',
    () =>
      Effect.gen(function* () {
        const { code, stdout, output } = yield* run(['key', 'fmt-check'])
        assert.notInclude(output, 'ReferenceError')
        assert.strictEqual(code, 0, output)
        assert.include(stdout, '"task":"fmt-check"')
      }),
    30_000,
  )

  it.effect(
    'enroll on a machine without a key names the command that makes one',
    () =>
      Effect.gen(function* () {
        const { code, output } = yield* run(['enroll'])
        assert.strictEqual(code, 8, output)
        assert.include(output, 'Make one first: `node tooling/cache/main.ts keygen`')
      }),
    30_000,
  )
})

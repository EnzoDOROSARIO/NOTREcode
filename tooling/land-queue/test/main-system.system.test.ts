import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/**
 * `main-system.ts` driven by the own script's checks (`main-system-stub.sh`): the nightly system run on main, its
 * partial result and resume, known-reds merge on every reachable lander, leads and notify.
 */

const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`

describe('main-system', () => {
  it.effect(
    'records main system reds, resumes a partial run, merges every lander known reds and names new reds',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        const root = path.resolve(import.meta.dirname, '..', '..', '..')
        const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-main-system-test-' })
        const wrapper = path.join(scratch, 'main-system')
        const script = path.join(root, 'tooling/land-queue/main-system.ts')
        yield* fs.writeFileString(wrapper, `#!/usr/bin/env bash\nexec ${quote(process.execPath)} ${quote(script)} "$@"\n`)
        yield* fs.chmod(wrapper, 0o755)
        const stub = path.join(root, 'tooling/land-queue/test/main-system-stub.sh')
        const result = yield* Effect.scoped(
          Effect.gen(function* () {
            const handle = yield* spawner.spawn(ChildProcess.make('bash', [stub, wrapper], { cwd: root, extendEnv: true, stdin: 'ignore' }))
            const [stdout, stderr, exitCode] = yield* Effect.all(
              [Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr)), handle.exitCode],
              { concurrency: 'unbounded' },
            )

            return { stdout, stderr, code: Number(exitCode) }
          }),
        )
        const output = `${result.stdout}${result.stderr}`
        assert.strictEqual(result.code, 0, output)
        assert.include(result.stdout, 'pass=')
        assert.include(result.stdout, ' fail=0')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    120_000,
  )
})

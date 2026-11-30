import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/**
 * `.github/scripts/ci-provider.sh` reads the lane's allowance with `jq` from its first reading on, and a host without `jq`
 * met a bare `jq: command not found` at that line: the job died on a shell error that names neither the missing tool nor
 * the step that installs it. The script must say what is missing and how to get it, before it reads anything.
 *
 * The run below is the real script on a `PATH` holding no binary at all, which is what a runner image without `jq` looks
 * like to it: bash is spawned by its absolute path, so the empty `PATH` is the script's problem and not the test's.
 */
const root = new URL('../../../', import.meta.url).pathname
const script = `${root}.github/scripts/ci-provider.sh`

it.effect(
  'without jq on PATH the script exits 2 and names the install step',
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner

        const lookup = yield* spawner.spawn(ChildProcess.make('bash', ['-c', 'command -v bash']))
        const [found, stdout] = yield* Effect.all([lookup.exitCode, Stream.mkString(Stream.decodeText(lookup.stdout))], { concurrency: 'unbounded' })
        assert.strictEqual(Number(found), 0, 'bash must be on PATH for this test to find it by name')
        const bash = stdout.trim()

        const dir = yield* fs.makeTempDirectoryScoped()
        const emptyBin = path.join(dir, 'bin')
        const switchFile = path.join(dir, 'ci-provider')
        const output = path.join(dir, 'output')
        yield* fs.makeDirectory(emptyBin, { recursive: true })
        yield* fs.writeFileString(switchFile, 'auto\n')
        yield* fs.writeFileString(output, '')

        const handle = yield* spawner.spawn(
          ChildProcess.make(bash, [script], {
            cwd: dir,
            stdin: 'ignore',
            // A clean environment whose only directory holds no binary: `command -v jq` must fail, and the script must
            // not reach `curl` (the API URL stays a `file://` path, so no request can leave this machine).
            extendEnv: false,
            env: {
              PATH: emptyBin,
              CI_PROVIDER_FILE: switchFile,
              CI_LANE_NOW: '1795000000',
              GITHUB_OUTPUT: output,
              GITHUB_RUN_ID: '1',
              GITHUB_EVENT_NAME: 'push',
              GITHUB_REPOSITORY: 'o/r',
              GITHUB_API_URL: 'file:///nonexistent',
            },
          }),
        )
        const [code, printed] = yield* Effect.all([handle.exitCode, Stream.mkString(Stream.decodeText(handle.stdout))], {
          concurrency: 'unbounded',
        })
        assert.strictEqual(Number(code), 2)
        assert.include(printed, 'jq is missing')
        assert.include(printed, 'nix shell nixpkgs#jq')
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  10_000,
)

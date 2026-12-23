import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { Runner } from '../runner.ts'

/**
 * A macOS host has no `timeout`, and a shard there ended before its install (2026-12-23: a gate on another host could not
 * use m1). The remote shell gets one from `Runner.remoteTimeout`; here its PATH holds perl, sleep and sh alone.
 */
const inBareShell = (script: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const bin = yield* fs.makeTempDirectoryScoped()
    for (const tool of ['perl', 'sleep', 'sh']) {
      const found = yield* spawner.string(ChildProcess.make('sh', ['-c', `command -v ${tool}`]))
      yield* fs.symlink(found.trim(), `${bin}/${tool}`)
    }
    const handle = yield* spawner.spawn(ChildProcess.make(`${bin}/sh`, ['-c', script], { env: { PATH: bin }, extendEnv: false, stdin: 'ignore' }))

    return (yield* Stream.mkString(Stream.decodeText(handle.stdout))).trim()
  }).pipe(Effect.scoped)

/** `gone` once the process ended; its state when it still runs two seconds later. */
const stateOf = (pid: string) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner

    return (yield* spawner.string(
      ChildProcess.make('sh', [
        '-c',
        'for i in 1 2 3 4 5 6 7 8 9 10; do s=$(ps -o stat= -p "$0"); case $s in ""|Z*) echo gone; exit;; esac; sleep 0.2; done; echo "$s"',
        pid,
      ]),
    )).trim()
  })

describe('the timeout of a remote shell', () => {
  it.layer(NodeServices.layer)(it => {
    it.effect('without the definition the command never runs', () =>
      Effect.gen(function* () {
        assert.strictEqual(yield* inBareShell('timeout 20 sh -c "echo ran" 2>/dev/null; echo $?'), '127')
      }),
    )

    it.effect('the command runs with its environment, and its exit code is the answer', () =>
      Effect.gen(function* () {
        assert.strictEqual(yield* inBareShell(`${Runner.remoteTimeout}; NAMED=yes timeout 20 sh -c 'echo "$NAMED $1"; exit 7' sh 'a b'; echo $?`), 'yes a b\n7')
      }),
    )

    it.effect('a command past its time ends with everything it started, and the answer is 124', () =>
      Effect.gen(function* () {
        const [child = '', ...rest] = (yield* inBareShell(`${Runner.remoteTimeout}; timeout 1 sh -c 'sleep 600 >/dev/null & echo $!; wait'; echo $?`)).split(
          '\n',
        )
        assert.match(child, /^\d+$/u)
        assert.deepStrictEqual(rest, ['124'])
        // The group was sent TERM with it: the grandchild's pid answers no more, or it is a corpse nobody collected yet.
        assert.strictEqual(yield* stateOf(child), 'gone')
      }),
    )
  })
})

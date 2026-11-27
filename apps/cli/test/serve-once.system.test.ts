import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Fiber, FileSystem, Option, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

const main = new URL('../src/main.ts', import.meta.url)

/**
 * Two real `mao serve` processes: one home runs one server, because two would both run its triggers and schedules. The
 * second refuses before booting and names the first (pid, address) and how to open or stop it; another home still serves.
 */
describe('mao serve: one server per home', () => {
  it.live(
    'a second `mao serve` on the same home refuses and names the running one; a different home starts',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        const script = yield* path.fromFileUrl(main)
        const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-serve-once-' })
        const home = path.join(root, 'home')
        const other = path.join(root, 'other')
        // HOME is the scratch root: the default `~/.maocode` is never the developer's own installation.
        const envOf = (installation: string) => ({ HOME: root, MAOCODE_HOME: installation, MAOCODE_SHARED_SERVER: 'off', MAOCODE_OPEN: '0', NO_COLOR: '1' })

        /** A `mao serve` whose first `http://` line is its address; `None` when it exits first. */
        const serve = (installation: string) =>
          Effect.gen(function* () {
            const child = yield* spawner.spawn(
              ChildProcess.make('node', [script, 'serve', '--port', '0'], {
                env: envOf(installation),
                extendEnv: true,
                stdin: 'ignore',
                killSignal: 'SIGKILL',
              }),
            )
            const stderr = yield* Effect.forkScoped(Stream.mkString(Stream.decodeText(child.stderr)))
            const url = yield* child.stdout.pipe(
              Stream.decodeText,
              Stream.splitLines,
              Stream.filter(line => line.startsWith('http://')),
              Stream.runHead,
            )
            return { child, url, stderr }
          })

        const first = yield* serve(home)
        assert.isTrue(Option.isSome(first.url), 'the first `mao serve` binds')
        const url = Option.getOrElse(first.url, () => '')

        const second = yield* serve(home)
        assert.isTrue(Option.isNone(second.url), 'the second one never binds')
        assert.strictEqual(Number(yield* second.child.exitCode), 1)
        const refusal = yield* Fiber.join(second.stderr)
        assert.include(refusal, `pid ${String(first.child.pid)})`, 'it names the running server')
        assert.include(refusal, url, 'and where it answers')
        assert.include(refusal, `kill ${String(first.child.pid)}`, 'and how to stop it')
        assert.include(refusal, `MAOCODE_HOME=${home} mao web login`, 'and how to open it')

        const elsewhere = yield* serve(other)
        assert.isTrue(Option.isSome(elsewhere.url), 'another home has its own server')
        assert.notStrictEqual(
          Option.getOrElse(elsewhere.url, () => ''),
          url,
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Three `mao serve` processes from source (~2-4 s each to boot).
    60_000,
  )
})

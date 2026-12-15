import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Queue, Schedule, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import type { HostSignal } from '../src/contracts.ts'
import { nodeHost } from '../src/node.ts'
import { PortableCommands } from '../src/portable-commands.ts'
import { PortablePlatform } from '../src/portable-platform.ts'

const windows = globalThis.process.platform === 'win32'

/** Starts the signal fixture detached, waiting on `signal`, and answers its handle and its output lines once it is ready. */
const signalChild = (signal: HostSignal) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const child = yield* path.fromFileUrl(new URL('./fixtures/signal-child.ts', import.meta.url))
    const handle = yield* ChildProcess.make(nodeHost.execPath, [child, signal], { detached: true, stdin: 'ignore', stderr: 'inherit' })
    const lines = yield* Queue.unbounded<string>()
    yield* handle.stdout.pipe(
      Stream.decodeText,
      Stream.splitLines,
      Stream.runForEach(line => Queue.offer(lines, line)),
      Effect.forkScoped,
    )
    assert.strictEqual(yield* Queue.take(lines), 'ready')
    return { handle, lines }
  })

/** Polls until `pid` is gone; the caller's own timeout bounds the wait. */
const gone = (pid: number) => nodeHost.isAlive(pid).pipe(Effect.repeat({ schedule: Schedule.spaced('50 millis'), while: alive => alive }))

describe('nodeHost across processes', () => {
  // The real clock: a wait polls a pid in real time.
  it.layer(PortablePlatform.layer(NodeServices.layer), { excludeTestServices: true })(it => {
    // Spawns a Node child and waits for it to boot and exit; process startup takes longer than the 2 s default on a loaded machine.
    it.effect.skipIf(windows)(
      'signals a detached group, delivers it to onSignal, and exits with setExitCode',
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const { handle, lines } = yield* signalChild('SIGTERM')
            assert.isTrue(yield* nodeHost.isGroupAlive(handle.pid))
            yield* nodeHost.signalGroup({ pid: handle.pid, signal: 'SIGTERM' })
            assert.strictEqual(yield* Queue.take(lines), 'received SIGTERM')
            const exitCode = yield* handle.exitCode
            assert.strictEqual(Number(exitCode), 7)
            assert.isFalse(yield* nodeHost.isAlive(handle.pid))
          }),
        ),
      15_000,
    )

    // The serve takeover's request: a real SIGUSR2 on macOS and Linux, the mailbox on Windows, the same onSignal either way.
    it.effect(
      'delivers SIGUSR2 to another process through signal and onSignal',
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const { handle, lines } = yield* signalChild('SIGUSR2')
            yield* nodeHost.signal({ pid: handle.pid, signal: 'SIGUSR2' })
            assert.strictEqual(yield* Queue.take(lines), 'received SIGUSR2')
            assert.strictEqual(Number(yield* handle.exitCode), 7)
          }),
        ),
      15_000, // spawns real Node children, whose start-up outlasts the 10 s default on a loaded machine
    )

    it.effect(
      'starts a detached child whose stdout and stderr append to the log, and answers its own pid',
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem
            const path = yield* Path.Path
            const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-host-detached-' })
            const log = path.join(directory, 'child.log')
            yield* fs.writeFileString(log, 'before\n')
            const pid = yield* nodeHost.spawnDetached({
              command: nodeHost.execPath,
              args: ['-e', 'console.log(`out ${process.pid}`); console.error(`err ${process.env.NOTRECODE_PROBE}`)'],
              cwd: directory,
              env: {
                ...Object.fromEntries(Object.entries(yield* nodeHost.env).flatMap(([name, value]) => (value === undefined ? [] : [[name, value]]))),
                NOTRECODE_PROBE: 'seen',
              },
              log,
            })
            yield* gone(pid)
            const text = yield* fs.readFileString(log)
            assert.include(text, 'before\n')
            assert.include(text, `out ${String(pid)}`)
            assert.include(text, 'err seen')
            // A program that does not exist fails the call instead of answering a pid nobody holds.
            const missing = yield* Effect.flip(
              nodeHost.spawnDetached({ command: path.join(directory, 'no-such-program'), args: [], cwd: directory, env: {}, log }),
            )
            assert.strictEqual(missing._tag, 'HostSpawnFailed')
          }),
        ),
      15_000, // spawns real Node children, whose start-up outlasts the 10 s default on a loaded machine
    )

    // A `.cmd` leader is cmd.exe: killing it alone would leave the Node it started running, so a group signal stops the tree.
    it.effect.runIf(windows)(
      'stops a whole Windows process tree on a group signal',
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem
            const path = yield* Path.Path
            const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-host-tree-' })
            yield* fs.writeFileString(
              path.join(directory, 'tree.cmd'),
              `@"${nodeHost.execPath}" -e "console.log(process.pid); setInterval(function () {}, 1073741824)"\r\n`,
            )
            const handle = yield* ChildProcess.make('tree', [], {
              cwd: directory,
              env: { PATH: `${directory};${(yield* nodeHost.env)['PATH'] ?? ''}` },
              detached: true,
              stdin: 'ignore',
            })
            const grandchild = Number(
              yield* handle.stdout.pipe(
                Stream.decodeText,
                Stream.splitLines,
                Stream.runHead,
                Effect.map(line => (line._tag === 'Some' ? line.value : '')),
              ),
            )
            assert.isTrue(yield* nodeHost.isAlive(grandchild))
            assert.isTrue(yield* nodeHost.isGroupAlive(handle.pid))
            yield* nodeHost.signalGroup({ pid: handle.pid, signal: 'SIGTERM' })
            yield* gone(grandchild)
            yield* gone(handle.pid)
          }),
        ),
      15_000, // spawns real Node children, whose start-up outlasts the 10 s default on a loaded machine
    )

    // What every `shell: true` and `npm`-style shim relies on: run for real through the decorated spawner.
    it.effect.runIf(windows)(
      'runs a .cmd shim with every argument intact, and shell: true in the resolved POSIX shell',
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem
            const path = yield* Path.Path
            const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
            const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-host-shim-' })
            yield* fs.writeFileString(
              path.join(directory, 'argv.cmd'),
              `@"${nodeHost.execPath}" -e "console.log(JSON.stringify(process.argv.slice(1)))" -- %*\r\n`,
            )
            const words = ['a b', 'x&y|z', '"q"', '100%', 'c:\\path\\', '^caret', '!bang!', '%PATH%', '']
            const printed = yield* spawner.string(ChildProcess.make('argv', words, { env: { PATH: `${directory};${(yield* nodeHost.env)['PATH'] ?? ''}` } }))
            assert.deepStrictEqual(JSON.parse(printed.trim()), words)
            const shell = yield* PortableCommands.resolveWindowsShell({ fs, path })(yield* nodeHost.env)
            if (shell.kind !== 'posix') return
            const posix = yield* spawner.string(ChildProcess.make('printf "%s|" "$((1 + 2))" a\\ b', { shell: true }))
            assert.strictEqual(posix, '3|a b|')
          }),
        ),
      15_000, // spawns real Node children, whose start-up outlasts the 10 s default on a loaded machine
    )
  })
})

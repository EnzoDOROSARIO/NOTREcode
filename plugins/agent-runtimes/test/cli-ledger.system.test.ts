import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Host } from '@notrecode/host'
import { Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { CliLedger, makeCliLedger } from '../src/cli-ledger.ts'

/**
 * Golden rule 13 across processes: a `notre serve` killed with SIGKILL leaves its `codex exec` group running with parent 1,
 * and only the next start can take it down. A detached child stands for that CLI group; a process that already exited
 * stands for the killed server.
 */

/** A process group that runs until someone signals it: its pid once it printed that it is up. */
const longCli = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const handle = yield* spawner.spawn(
    ChildProcess.make(process.execPath, ['-e', 'console.log("up"); setInterval(() => {}, 1000)'], { stdout: 'pipe', stderr: 'ignore', detached: true }),
  )
  yield* handle.stdout.pipe(Stream.decodeText(), Stream.take(1), Stream.runDrain)

  return handle
})

/** The pid of a process that has exited: an owner that is provably gone. */
const goneOwner = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const handle = yield* spawner.spawn(ChildProcess.make(process.execPath, ['-e', ''], { stdout: 'ignore', stderr: 'ignore' }))
  yield* handle.exitCode

  return handle.pid
})

describe('external agent CLIs a killed server left running', () => {
  it.live(
    'the next start stops a group whose owner is gone, and leaves one whose owner still runs',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const host = yield* Host
        const home = yield* fs.makeTempDirectoryScoped({ prefix: 'cli-ledger-' })
        const directory = path.join(home, 'agent-runtimes', 'processes')
        yield* fs.makeDirectory(directory, { recursive: true })
        const orphanCli = yield* longCli
        const ownedCli = yield* longCli
        const orphan = orphanCli.pid
        const owned = ownedCli.pid
        const dead = yield* goneOwner
        const entry = (pid: number, owner: number) => JSON.stringify({ pid, owner, runtime: 'codex', runId: `run-${pid}` })
        yield* fs.writeFileString(path.join(directory, `codex-${orphan}.json`), entry(orphan, dead))
        yield* fs.writeFileString(path.join(directory, `codex-${owned}.json`), entry(owned, host.pid))

        const scope = yield* Effect.scope
        yield* makeCliLedger({ fs, path, runtime: 'codex', scope }).pipe(Effect.provideService(CliLedger, { home }))

        assert.isFalse(yield* fs.exists(path.join(directory, `codex-${orphan}.json`)))
        assert.isTrue(yield* fs.exists(path.join(directory, `codex-${owned}.json`)), "a live server's turn is not this start's to stop")
        assert.isTrue(yield* host.isGroupAlive(owned))
        // The orphan's own exit is the signal that the start stopped it.
        yield* orphanCli.exitCode.pipe(Effect.ignore)
        assert.isFalse(yield* host.isGroupAlive(orphan))
        yield* host.signalGroup({ pid: owned, signal: 'SIGTERM' })
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Three node processes on a loaded runner.
    30_000,
  )
})

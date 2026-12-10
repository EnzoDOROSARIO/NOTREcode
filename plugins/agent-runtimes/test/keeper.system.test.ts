import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Host } from '@maocode/host'
import { Effect, FileSystem, Path, Schedule } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { KeeperClient } from '../src/keeper/client.ts'

/**
 * The keeper across processes, with a fake CLI (`/bin/sh` writing a marker file and printing two lines). A server that
 * gave up waiting for its keeper (seen at load 27: the keeper listened after the server's limit) never attaches, so a
 * CLI the keeper started on its own would answer nobody and the whole turn would be lost.
 */

const fakeTurn = (options: { readonly attachTimeoutMs: number }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const host = yield* Host
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const home = yield* fs.makeTempDirectoryScoped({ prefix: 'keeper-' })
    const marker = path.join(home, 'cli-ran')
    const record = yield* KeeperClient.start(spawner, {
      home,
      runId: 'run-keeper-test',
      binary: '/bin/sh',
      args: ['-c', `echo ran > '${marker}'; echo one; echo two`],
      cwd: home,
      env: {},
      stdin: null,
      owner: { home, pid: host.pid },
      attachTimeoutMs: options.attachTimeoutMs,
      // Starting a keeper from source takes seconds on a busy machine: only its own wait is short here.
      listenTimeoutMs: 30_000,
      cleanup: [],
      account: null,
    })
    return { home, marker, record, recordPath: KeeperClient.recordOf({ path, home, runId: 'run-keeper-test' }) }
  })

const exited = (pid: number) =>
  Effect.gen(function* () {
    const host = yield* Host
    yield* host.isAlive(pid).pipe(Effect.repeat({ schedule: Schedule.spaced('50 millis'), while: alive => alive }), Effect.timeout('10 seconds'))
  })

describe('keeper', () => {
  it.live(
    'a keeper nobody attaches to exits without running its CLI',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const turn = yield* fakeTurn({ attachTimeoutMs: 300 })
        assert.isNull(turn.record.childPid, 'the CLI waits for a server to attach')
        yield* exited(turn.record.pid)
        assert.isFalse(yield* fs.exists(turn.marker), 'the CLI never ran')
        assert.isFalse(yield* fs.exists(turn.recordPath), 'the keeper removed its record')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // A keeper starts as a node process from source: seconds on a loaded machine.
    40_000,
  )

  it.live(
    'a server that cannot record the launch never starts the CLI',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const turn = yield* fakeTurn({ attachTimeoutMs: 300 })
        const refused = yield* KeeperClient.attach({
          record: turn.record,
          authorize: Effect.fail('the run record is unavailable'),
          onAttached: () => Effect.void,
          onLine: () => Effect.void,
        }).pipe(Effect.scoped, Effect.flip)
        assert.strictEqual(refused, 'the run record is unavailable')
        yield* exited(turn.record.pid)
        assert.isFalse(yield* fs.exists(turn.marker), 'attached but never launched: the CLI never ran')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // A keeper starts as a node process from source: seconds on a loaded machine.
    40_000,
  )

  it.live(
    "the CLI starts on a server's launch, and that server reads every line",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const turn = yield* fakeTurn({ attachTimeoutMs: 10_000 })
        const seen: Array<string> = []
        const result = yield* KeeperClient.attach({
          record: turn.record,
          authorize: Effect.sync(() => seen.push('authorized')),
          onAttached: attached => Effect.sync(() => seen.push(attached.childPid === null ? 'no pid' : 'pid')),
          onLine: line => Effect.sync(() => seen.push(line.text)),
        }).pipe(Effect.scoped)
        assert.deepStrictEqual(seen, ['authorized', 'pid', 'one', 'two'])
        assert.strictEqual(result.exitCode, 0)
        assert.isTrue(yield* fs.exists(turn.marker))
        // The keeper leaves once the server said it is done and closed its connection.
        yield* exited(turn.record.pid)
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // A keeper starts as a node process from source: seconds on a loaded machine.
    40_000,
  )
})

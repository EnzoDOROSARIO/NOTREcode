import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Host } from '@notrecode/host'
import { Deferred, Effect, Fiber, FileSystem, Option, Path, Schedule, type Scope } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { claudeCodeProtocol } from '../src/index.ts'
import { KeeperClient } from '../src/keeper/client.ts'
import type { KeeperRecord } from '../src/keeper/wire.ts'
import { runExternalProcess } from '../src/process.ts'
import { scratch, type Scratch } from './harness.ts'

/**
 * A turn that arrives while its thread's warm session closes runs all the same: on that session when the turn was there
 * first, else on a fresh one.
 *
 * Incident 2026-12-24 00:59:13 and 01:07:11: a server making room for a new session read the list of idle ones, then
 * closed them one after another. A turn that started in between attached to a session about to be closed, its message
 * went to a closed stdin, and the run failed (runs 88179076 and e6560a00).
 */
const timeout = 60_000

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>) =>
  it.live(name, () => Effect.scoped(Effect.provide(test(), NodeServices.layer)), timeout)

const linesOf = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem

    return (yield* fs.readFileString(file).pipe(Effect.orElseSucceed(() => ''))).split('\n').filter(line => line !== '')
  })

const threadId = 'closing-thread'

/** One thread whose warm session runs the fake CLI: its turns, the session's keeper and the files the CLI leaves. */
const threadOf = (dirs: Scratch, options: { readonly idleMs: number; readonly holdsExit: boolean }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const host = yield* Host
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const beside = (name: string) => path.join(path.dirname(dirs.home), name)
    const files = { spawns: beside('spawns.log'), inputs: beside('inputs.log'), exit: beside('exit') }
    const script = yield* path.fromFileUrl(new URL('./fixtures/fake-claude-warm.mjs', import.meta.url))
    const claude = beside('claude')
    const held = options.holdsExit ? `FAKE_WARM_EXIT_GATE='${files.exit}' ` : ''
    yield* fs.writeFileString(
      claude,
      `#!/bin/sh\nexec env FAKE_CLI_SPAWNS='${files.spawns}' FAKE_WARM_INPUTS='${files.inputs}' ${held}'${process.execPath}' '${script}' "$@"\n`,
    )
    yield* fs.chmod(claude, 0o755)
    const turn = (uuid: string, onStart: Effect.Effect<void> = Effect.void) =>
      runExternalProcess(spawner, {
        binary: claude,
        extraArgs: [],
        cwd: dirs.workspace,
        environment: {},
        protocol: claudeCodeProtocol,
        prompt: '',
        sessionId: null,
        model: null,
        exportDir: null,
        approvalMode: 'ask',
        register: () => undefined,
        unregister: () => undefined,
        onEvents: () => Effect.void,
        keeper: {
          home: dirs.workspace,
          runId: `closing-${uuid}`,
          account: null,
          cleanup: [],
          attachTimeoutMs: 10_000,
          authorize: Effect.void,
          session: {
            threadId,
            messages: [{ uuid, text: `message ${uuid}`, images: [] }],
            idleMs: options.idleMs,
            backgroundPinMs: 1_800_000,
            unansweredMs: 900_000,
            maxWarmIdle: 8,
            onStart: () => onStart,
          },
        },
      }).pipe(Effect.timeout('30 seconds'))
    const keepers = Effect.gen(function* () {
      const names = yield* fs
        .readDirectory(path.dirname(KeeperClient.recordOf({ path, home: dirs.workspace, runId: 'any' })))
        .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
      const found = yield* Effect.forEach(
        names.filter(name => name.startsWith('session-') && name.endsWith('.json')),
        name => KeeperClient.find({ home: dirs.workspace, runId: name.slice(0, -'.json'.length) }),
      )

      return found.flatMap(record => (Option.isSome(record) ? [record.value] : []))
    })
    yield* Effect.addFinalizer(() =>
      Effect.flatMap(keepers, left =>
        Effect.forEach(left, record =>
          Effect.all([
            host.signalGroup({ pid: record.childPid ?? 0, signal: 'SIGKILL' }).pipe(Effect.ignore),
            host.signal({ pid: record.pid, signal: 'SIGKILL' }).pipe(Effect.ignore),
          ]),
        ),
      ).pipe(Effect.ignore),
    )
    const keeper = Effect.flatMap(keepers, ([record]) => (record === undefined ? Effect.die('the warm session has no keeper') : Effect.succeed(record)))

    return { files, turn, keeper }
  })

describe('a turn that meets its closing session', () => {
  live('keeps the session a server wants to close for room, when the turn attached first', () =>
    Effect.gen(function* () {
      const services = yield* Effect.context<NodeServices.NodeServices>()
      const thread = yield* threadOf(yield* scratch, { idleMs: 600_000, holdsExit: false })
      assert.strictEqual((yield* thread.turn('first')).exitCode, 0)
      // The server's list, read while the session was idle.
      const listed = yield* thread.keeper
      // Between the turn's connection and its message: the moment both lost messages went to a closed stdin.
      const second = yield* thread.turn('second', Effect.asVoid(KeeperClient.reap(listed)).pipe(Effect.provideContext(services)))
      assert.strictEqual(second.exitCode, 0, second.signal ?? '')
      assert.deepStrictEqual(yield* linesOf(thread.files.inputs), ['first', 'second'])
      assert.lengthOf(yield* linesOf(thread.files.spawns), 1, 'the turn went on in the session it was attached to')
    }),
  )

  const closers: ReadonlyArray<{
    readonly by: string
    readonly idleMs: number
    readonly close: (record: KeeperRecord) => Effect.Effect<unknown, unknown, NodeServices.NodeServices>
  }> = [
    { by: 'a server making room', idleMs: 600_000, close: record => KeeperClient.reap(record) },
    { by: 'its own idle timer', idleMs: 200, close: () => Effect.void },
    { by: 'a server that stopped it', idleMs: 600_000, close: record => KeeperClient.stop(record) },
  ]
  for (const closer of closers)
    live(`starts a fresh session when its own is being closed by ${closer.by}`, () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const thread = yield* threadOf(yield* scratch, { idleMs: closer.idleMs, holdsExit: true })
        assert.strictEqual((yield* thread.turn('first')).exitCode, 0)
        const record = yield* thread.keeper
        const closing = yield* Effect.forkChild(closer.close(record).pipe(Effect.ignore))
        // The CLI read the end of its stdin and has not ended yet; a killed one ends at once.
        yield* fs
          .exists(`${thread.files.exit}.closing`)
          .pipe(
            Effect.repeat({ schedule: Schedule.spaced('10 millis'), until: seen => seen }),
            Effect.timeoutOption(closer.by === 'a server that stopped it' ? '10 millis' : '10 seconds'),
          )
        const attached = yield* Deferred.make<void>()
        const second = yield* Effect.forkChild(thread.turn('second', Effect.asVoid(Deferred.succeed(attached, undefined))))
        // A turn that takes the closing session says so here; one that waits for it to leave cannot, so the wait is bounded.
        yield* Deferred.await(attached).pipe(Effect.timeoutOption('2 seconds'))
        yield* fs.writeFileString(thread.files.exit, '')
        const result = yield* Fiber.join(second)
        assert.strictEqual(result.exitCode, 0, result.signal ?? '')
        assert.deepStrictEqual(yield* linesOf(thread.files.inputs), ['first', 'second'], 'the message reached one CLI, once')
        assert.lengthOf(yield* linesOf(thread.files.spawns), 2, 'the closing session was not used again')
        yield* Fiber.join(closing)
      }),
    )
})

import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Host } from '@maocode/host'
import { makeKernel } from '@maocode/kernel'
import { leftoversPlugin } from '@maocode/leftovers'
import { leftoversList, leftoversRemove } from '@maocode/leftovers/contracts'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { Clock, Effect, Ref, Schema } from 'effect'
import { processesList, processesStart } from '../src/contracts.ts'
import { processesPlugin } from '../src/index.ts'
import { installation, nodeCommand, script, shutdown } from './harness.ts'

const Lock = Schema.Struct({ pid: Schema.Number, startedAt: Schema.Number })

/** One ledger row, narrowed to what this test checks. */
const LedgerRecord = Schema.Struct({
  id: Schema.String,
  pid: Schema.NullOr(Schema.Number),
  owner: Schema.Struct({ thread: Schema.NullOr(Schema.String), pid: Schema.NullOr(Schema.Number) }),
})

/** The plugin under test plus the leftovers kind it contributes, on one home. */
const kernelWith = (home: string) =>
  makeKernel([processesPlugin({ home }), leftoversPlugin({ kinds: ['process'], home })]).pipe(Effect.provide(NodeServices.layer))

/** Reads until `done` accepts the value, or the deadline passes; the last read is always returned. */
const waitUntil = <A, E, R>(read: Effect.Effect<A, E, R>, done: (value: A) => boolean, timeoutMs = 15_000): Effect.Effect<A, E, R> =>
  Effect.gen(function* () {
    const deadline = (yield* Clock.currentTimeMillis) + timeoutMs
    const loop = (): Effect.Effect<A, E, R> =>
      Effect.gen(function* () {
        const value = yield* read
        if (done(value) || (yield* Clock.currentTimeMillis) >= deadline) return value
        yield* Effect.sleep('100 millis')
        return yield* loop()
      })
    return yield* loop()
  })

/**
 * These spawn real supervisors and real children: the claim is that a process this installation did not start itself is
 * never signalled, which no in-process fake can prove. Starting a Node child and a supervisor costs 250–500 ms each on a
 * loaded machine.
 */
describe('leftovers kind process', () => {
  it.live(
    'lists a process its own supervisor orphaned after a restart and stops it through processes.stop, while a child the test started itself survives',
    () =>
      Effect.gen(function* () {
        const { home, fs, path } = yield* installation
        const sleeper = yield* script('setInterval(() => {}, 1000)\n')
        const host = yield* Host
        const first = yield* kernelWith(home)
        const orphanPid = yield* Ref.make<number | null>(null)
        const ownChildPid = yield* Ref.make<number | null>(null)

        const kill = (ref: Ref.Ref<number | null>) =>
          Effect.gen(function* () {
            const pid = yield* Ref.get(ref)
            if (pid !== null) yield* host.signalGroup({ pid, signal: 'SIGKILL' }).pipe(Effect.ignore)
          })

        yield* Effect.ensuring(
          Effect.gen(function* () {
            const started = yield* first.invoke(processesStart, { name: 'orphan-me', command: nodeCommand(sleeper.file), cwd: sleeper.directory })
            assert.strictEqual(started.status, 'running')
            assert.isNumber(started.pid)
            yield* Ref.set(orphanPid, started.pid)

            // The start recorded who asked for it: the ledger is what lists it once that owner is gone.
            const ledger = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Array(LedgerRecord)))(
              yield* fs.readFileString(path.join(home, 'leftovers', 'owners.json')),
            )
            const owned = ledger.find(entry => entry.id === 'owned:process/orphan-me')
            assert.isDefined(owned, 'processes.start writes an ownership record')
            assert.strictEqual(owned?.owner.thread, null, 'no thread in this test: the owner is the calling participant')
            assert.strictEqual(owned?.pid, started.pid)

            // SIGKILL the supervisor itself: its record stays on disk and its child (its own process group) keeps running.
            const lock = yield* fs.readFileString(path.join(home, 'processes', 'supervisor.lock'))
            const supervisor = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Lock))(lock)
            yield* host.signalGroup({ pid: supervisor.pid, signal: 'SIGKILL' })
            const supervisorGone = yield* waitUntil(host.isAlive(supervisor.pid), alive => !alive, 5_000)
            assert.isFalse(supervisorGone, 'the supervisor is gone, so what a new one reconciles is on disk only')

            // A child this test started itself, outside the supervisor: removing its id answers `removed: false` and leaves it alive.
            const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
            const own = yield* spawner.spawn(
              ChildProcess.make(globalThis.process.execPath, [sleeper.file], { detached: true, stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' }),
            )
            const ownPid = Number(own.pid)
            yield* Ref.set(ownChildPid, ownPid)

            const second = yield* kernelWith(home)
            yield* Effect.ensuring(
              Effect.gen(function* () {
                // Listing spawns a fresh supervisor, whose boot reconciles the record it inherited.
                const records = yield* waitUntil(second.invoke(processesList, {}), all =>
                  all.some(record => record.name === 'orphan-me' && record.status === 'orphaned'),
                )
                assert.strictEqual(records.find(record => record.name === 'orphan-me')?.status, 'orphaned')

                const listed = yield* second.invoke(leftoversList, { kinds: ['process'] })
                assert.deepStrictEqual(listed.kinds, [{ kind: 'process', state: 'ok', count: 1, message: null }])
                assert.deepStrictEqual(
                  listed.items.map(entry => [entry.id, entry.removable]),
                  [['process:orphan-me', true]],
                )

                const removed = yield* second.invoke(leftoversRemove, {
                  ids: ['process:orphan-me', `process:${ownPid}`],
                  confirm: true,
                })
                assert.deepStrictEqual(removed.outcomes, [
                  { id: 'process:orphan-me', removed: true, message: 'Stopped.' },
                  { id: `process:${ownPid}`, removed: false, message: 'Not a current leftover: run leftovers.list again.' },
                ])

                const after = yield* second.invoke(processesList, {})
                assert.strictEqual(after.find(record => record.name === 'orphan-me')?.status, 'stopped')
                const remaining = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Array(LedgerRecord)))(
                  yield* fs.readFileString(path.join(home, 'leftovers', 'owners.json')),
                )
                assert.isUndefined(
                  remaining.find(entry => entry.id === 'owned:process/orphan-me'),
                  'stopping it drops the record',
                )
                assert.isTrue(yield* host.isAlive(ownPid), 'the test’s own child was never signalled')
                assert.deepStrictEqual((yield* second.invoke(leftoversList, { kinds: ['process'] })).items, [])
              }),
              shutdown(second),
            )
          }),
          Effect.gen(function* () {
            yield* kill(orphanPid)
            yield* kill(ownChildPid)
            yield* shutdown(first)
          }),
        )
      }).pipe(Effect.provide(NodeServices.layer)),
    // Two supervisors (a killed one and its replacement) and two Node children: 5–13 s on a loaded machine, where the
    // suite runs six files at once, so the 2 s default and a tight 15 s both flake.
    30_000,
  )
})

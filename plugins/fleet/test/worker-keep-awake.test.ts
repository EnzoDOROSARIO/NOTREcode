import { assert, describe, it } from '@effect/vitest'
import type { SleepInhibitorShape } from '@notrecode/keep-awake'
import { Effect, FileSystem, Option, Path, Ref } from 'effect'
import { runWorker, type WorkerOptions } from '../src/worker.ts'
import { live } from './cluster.ts'
import { makeTestCoordinator } from '../src/testing.ts'

/**
 * A worker daemon holds one keep-awake assertion while it works, so a shard on a laptop does not die with the lid; the
 * person joining the machine can turn that off (`notre worker join --no-keep-awake`). The inhibitor is the seam the hold
 * asks, so a real one that counts its holds is how this test sees what the daemon did.
 */

/** A real inhibitor: it counts the holds it was asked for and the releases each handle made. */
const countingInhibitor = Effect.gen(function* () {
  const holds = yield* Ref.make<ReadonlyArray<string>>([])
  const releases = yield* Ref.make(0)

  const service: SleepInhibitorShape = {
    kind: 'systemd-inhibit',
    unavailable: Effect.succeed(Option.none()),
    hold: request =>
      Effect.map(
        Ref.update(holds, reasons => [...reasons, request.reason]),
        () => ({ release: Ref.update(releases, count => count + 1) }),
      ),
  }
  return { service, holds: Ref.get(holds), releases: Ref.get(releases) }
})

/** The snapshot id a command runs in: the worker materializes nothing here, the directory simply has to exist. */
const snapshotId = 'keep-awake-run'

/**
 * One daemon of this test, joined to a real coordinator, then one real command run on it: what the hold did is what the
 * counting inhibitor saw. `keepAwake` is left out to take the daemon's own default.
 */
const joinedAndRun = Effect.fn('keep-awake test worker')(function* (input: { readonly keepAwake?: boolean | undefined }) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const coordinator = yield* makeTestCoordinator({ leaseTtlMs: 10_000, heartbeatMs: 1_000 })
  const token = yield* coordinator.issueEnrollmentToken(60_000)
  const homeDirectory = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-worker-keep-awake-' })
  yield* fs.makeDirectory(path.join(homeDirectory, 'runs', snapshotId), { recursive: true })
  const inhibitor = yield* countingInhibitor
  const options: WorkerOptions = {
    url: coordinator.url,
    token,
    workerId: 'worker-1',
    homeDirectory,
    slots: 1,
    inhibitor: inhibitor.service,
    ...(input.keepAwake === undefined ? {} : { keepAwake: input.keepAwake }),
  }
  yield* Effect.forkScoped(Effect.scoped(runWorker(options)))
  yield* coordinator.awaitWorker('worker-1')
  const ran = yield* coordinator.runCommand({ workerId: 'worker-1', snapshotId, command: 'true', cwd: '.', timeoutMs: 5_000 })

  assert.strictEqual(ran.exitCode, 0)
  return { holds: yield* inhibitor.holds, releases: yield* inhibitor.releases }
})

describe('a worker holds the machine awake while it works', () => {
  // 15 s: a real worker over a loopback WebSocket and one real `node` command, as the drain test pays for.
  it.live(
    'a command holds one assertion for its length and gives it back when it ends',
    () =>
      live(
        Effect.gen(function* () {
          const worker = yield* joinedAndRun({})
          // The daemon first reaps what an earlier epoch left, under its own hold, before it serves the command.
          assert.deepStrictEqual(worker.holds, [
            'reaping what an old epoch left on this worker (fleet.moveCleanup)',
            'a command running on this worker (fleet.exec)',
          ])
          assert.strictEqual(worker.releases, 2)
        }),
      ),
    15_000,
  )

  // 15 s: the same daemon, joined with the hold switched off.
  it.live(
    'joined with --no-keep-awake the daemon runs the same command and asks the inhibitor for nothing',
    () =>
      live(
        Effect.gen(function* () {
          const worker = yield* joinedAndRun({ keepAwake: false })
          assert.deepStrictEqual(worker.holds, [])
          assert.strictEqual(worker.releases, 0)
        }),
      ),
    15_000,
  )
})

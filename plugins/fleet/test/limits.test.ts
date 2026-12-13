import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { ShellJobs, toolsCorePlugin, Workspace } from '@notrecode/tools-core'
import { Effect, FileSystem, Layer, Path } from 'effect'
import { fleetEnroll, fleetPlugin, fleetRun, takeSnapshot } from '../src/index.ts'
import { type Coordinator } from '../src/coordinator.ts'
import { runWorker } from '../src/worker.ts'
import { live } from './cluster.ts'
import { makeTestCoordinator } from '../src/testing.ts'

const mib = 1024 * 1024

/** A workspace with one big file, so a cap has something to refuse. */
const makeWorkspaceWith = Effect.fn('limits fixture')(function* (files: ReadonlyArray<readonly [string, number]>) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-limits-' })
  for (const [relative, bytes] of files) {
    const parent = relative.slice(0, relative.lastIndexOf('/'))
    if (parent !== '') yield* fs.makeDirectory(path.join(root, parent), { recursive: true })
    yield* fs.writeFileString(path.join(root, relative), 'x'.repeat(bytes))
  }

  return root
})

/** A coordinator with one in-process worker over a real loopback socket; no OS process, no time-based wait. */
const startOne = Effect.fn('limits cluster')(function* (caps: { readonly maxSnapshotMb?: number; readonly maxFileMb?: number }) {
  const coordinator = yield* makeTestCoordinator({ leaseTtlMs: 10_000, heartbeatMs: 1_000 })
  const setup = yield* Layer.build(Layer.merge(Workspace.layer('/limits-installation'), ShellJobs.layer))
  const kernel = yield* makeKernel([toolsCorePlugin(), fleetPlugin({ coordinator, ...caps })]).pipe(Effect.provide(setup))
  const enrollment = yield* kernel.invoke(fleetEnroll, {})
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-limits-worker-' })
  yield* Effect.forkScoped(
    Effect.scoped(
      runWorker({
        url: enrollment.url,
        token: enrollment.token,
        workerId: 'worker-1',
        homeDirectory: path.join(home, 'worker-1'),
        slots: 1,
      }),
    ),
  )
  yield* coordinator.awaitWorkers(1)

  return { coordinator, kernel }
})

/** What the workers have cached: a refusal that happens before the upload leaves this at zero. */
const cachedBlobs = (coordinator: Coordinator) =>
  Effect.map(coordinator.liveWorkers, workers => workers.reduce((total, worker) => total + worker.cachedBlobs.size, 0))

describe('fleet transfer limits', () => {
  it.live('a snapshot over the byte cap is refused, naming its largest files and the setting to raise', () =>
    live(
      Effect.gen(function* () {
        const root = yield* makeWorkspaceWith([
          ['data/rows.bin', 3 * mib],
          ['data/mid.bin', Math.round(1.5 * mib)],
          ['src/small.txt', 16],
        ])
        const outcome = yield* Effect.result(takeSnapshot(root, { maxBytes: mib }))
        assert.strictEqual(outcome._tag, 'Failure')
        if (outcome._tag === 'Success') return
        assert.strictEqual(outcome.failure._tag, 'SnapshotFailed')
        const named = ['data/rows.bin', 'data/mid.bin', 'src/small.txt'].map(file => outcome.failure.message.indexOf(file))
        assert.isTrue(
          named.every(index => index >= 0),
          'every file of the refused snapshot is named',
        )
        assert.deepStrictEqual(
          [...named].sort((left, right) => left - right),
          named,
        )
        assert.include(outcome.failure.hint, 'maxSnapshotMb')
      }),
    ),
  )

  it.live('a snapshot with one file over the per-file cap is refused, naming that file', () =>
    live(
      Effect.gen(function* () {
        const root = yield* makeWorkspaceWith([
          ['data/rows.bin', 2 * mib],
          ['src/small.txt', 16],
        ])
        const outcome = yield* Effect.result(takeSnapshot(root, { maxFileBytes: mib, maxBytes: 8 * mib }))
        assert.strictEqual(outcome._tag, 'Failure')
        if (outcome._tag === 'Success') return
        assert.strictEqual(outcome.failure._tag, 'SnapshotFailed')
        assert.include(outcome.failure.message, 'data/rows.bin')
        assert.include(outcome.failure.hint, 'maxFileMb')
      }),
    ),
  )

  it.live('no cap set carries a big workspace and a big file as before', () =>
    live(
      Effect.gen(function* () {
        const root = yield* makeWorkspaceWith([
          ['data/rows.bin', 3 * mib],
          ['src/small.txt', 16],
        ])
        const snapshot = yield* takeSnapshot(root, {})
        assert.deepStrictEqual(
          snapshot.manifest.map(entry => entry.path),
          ['data/rows.bin', 'src/small.txt'],
        )
        assert.strictEqual(snapshot.bytes, 3 * mib + 16)
      }),
    ),
  )

  it.live('fleet.run refuses a workspace over the snapshot cap before any blob reaches the worker', () =>
    live(
      Effect.gen(function* () {
        const root = yield* makeWorkspaceWith([['data/rows.bin', 3 * mib]])
        const cluster = yield* startOne({ maxSnapshotMb: 1 })
        const outcome = yield* Effect.result(cluster.kernel.invoke(fleetRun, { command: 'node -e "1"', workspace: root }))
        assert.strictEqual(outcome._tag, 'Failure')
        if (outcome._tag === 'Success') return
        assert.include(String(outcome.failure.message), 'data/rows.bin')
        assert.include(String(outcome.failure.hint), 'maxSnapshotMb')
        assert.strictEqual(yield* cachedBlobs(cluster.coordinator), 0)
      }),
    ),
  )

  it.live('fleet.run refuses one file over the per-file cap before any blob reaches the worker', () =>
    live(
      Effect.gen(function* () {
        const root = yield* makeWorkspaceWith([
          ['data/rows.bin', 2 * mib],
          ['src/small.txt', 16],
        ])
        const cluster = yield* startOne({ maxFileMb: 1, maxSnapshotMb: 16 })
        const outcome = yield* Effect.result(cluster.kernel.invoke(fleetRun, { command: 'node -e "1"', workspace: root }))
        assert.strictEqual(outcome._tag, 'Failure')
        if (outcome._tag === 'Success') return
        assert.include(String(outcome.failure.message), 'data/rows.bin')
        assert.include(String(outcome.failure.hint), 'maxFileMb')
        assert.strictEqual(yield* cachedBlobs(cluster.coordinator), 0)
      }),
    ),
  )

  it.live('with no cap set, fleet.run ships the same big workspace as today', () =>
    live(
      Effect.gen(function* () {
        const root = yield* makeWorkspaceWith([['data/rows.bin', 3 * mib]])
        const cluster = yield* startOne({})
        const { placement, result } = yield* cluster.kernel.invoke(fleetRun, { command: 'node -e "console.log(7)"', workspace: root })
        assert.strictEqual(placement.chosen, 'remote')
        assert.strictEqual(result.exitCode, 0)
        assert.include(result.stdout, '7')
        assert.isTrue((yield* cachedBlobs(cluster.coordinator)) > 0)
      }),
    ),
  )
})

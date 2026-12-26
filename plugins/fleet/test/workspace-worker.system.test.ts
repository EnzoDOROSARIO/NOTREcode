import { assert, describe, it } from '@effect/vitest'
import { localParticipant, withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { ShellJobs, toolsCorePlugin, Workspace } from '@notrecode/tools-core'
import { fsApplyPatch, fsRead, fsWrite } from '@notrecode/tools-core/contracts'
import { Effect, FileSystem, Layer, Path } from 'effect'
import type { Coordinator } from '../src/coordinator.ts'
import { fleetEnroll, fleetPlugin } from '../src/index.ts'
import { takeSnapshot } from '../src/snapshot.ts'
import { runWorker } from '../src/worker.ts'
import { makeWorkspacePlacements, type WorkspacePlacementRegistry, WorkspacePlacements } from '../src/workspace-operations.ts'
import { live, makeWorkspace } from './cluster.ts'
import { makeTestCoordinator } from '../src/testing.ts'

/**
 * Every test here boots real workers over loopback WebSockets, uploads real files and runs the real file tools on the
 * worker side, so a loaded machine can spend a second on one handshake. The deadline bounds a hung run; it asserts
 * nothing about speed.
 */
const deadline = 20_000

/** One thread's call: a placement is found by the thread the call names, as every tool call at home is. */
const asThread = <A, E, R>(thread: string, effect: Effect.Effect<A, E, R>, project?: string) =>
  effect.pipe(
    withInvocation({
      participant: localParticipant,
      scope: project === undefined ? { thread } : { thread, project },
      correlationId: `workspace-worker-${thread}`,
    }),
  )

interface Cluster {
  readonly coordinator: Coordinator
  readonly kernel: KernelShape
  readonly placements: WorkspacePlacementRegistry
  readonly homes: string
  readonly localRoot: string
  /** The frame tags each worker received, so a test can prove what the coordinator actually sent it. */
  readonly seen: Map<string, Set<string>>
}

const startCluster = Effect.fn('workspace worker test cluster')(function* (input: {
  readonly workers: ReadonlyArray<string>
  /** Staged bytes this home agrees to send one worker; unset carries no cap. */
  readonly maxStagedBytes?: number | undefined
}) {
  const coordinator = yield* makeTestCoordinator({ leaseTtlMs: 10_000, heartbeatMs: 1_000 })
  const placements = yield* makeWorkspacePlacements({
    coordinator,
    ...(input.maxStagedBytes === undefined ? {} : { maxStagedBytes: input.maxStagedBytes }),
  })
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  // The project folder of a thread with no placement: the local fast path must keep landing here.
  const localRoot = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-workspace-home-' })
  const homes = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-workspace-workers-' })
  const services = yield* Layer.build(Layer.mergeAll(Workspace.layer(localRoot), ShellJobs.layer, Layer.succeed(WorkspacePlacements, placements)))
  const kernel = yield* makeKernel([toolsCorePlugin(), fleetPlugin({ coordinator })]).pipe(Effect.provide(services))
  const enrollment = yield* kernel.invoke(fleetEnroll, {})
  const seen = new Map<string, Set<string>>()
  yield* Effect.forEach(
    input.workers,
    workerId =>
      Effect.gen(function* () {
        const tags = new Set<string>()
        seen.set(workerId, tags)
        yield* Effect.forkScoped(
          Effect.scoped(
            runWorker({
              url: enrollment.url,
              token: enrollment.token,
              workerId,
              homeDirectory: path.join(homes, workerId),
              slots: 1,
              onMessage: message => Effect.sync(() => void tags.add(message._tag)),
            }),
          ),
        )
      }),
    { discard: true },
  )
  yield* coordinator.awaitWorkers(input.workers.length)

  return { coordinator, kernel, placements, homes, localRoot, seen } satisfies Cluster
})

/** The staged root of a workspace on a worker, as the activation frame reported it. */
const rootOf = (homes: string, workerId: string, workspaceId: string, epoch: number) =>
  Effect.gen(function* () {
    const path = yield* Path.Path

    return path.join(homes, workerId, 'workspaces', workspaceId, String(epoch), 'root')
  })

describe('fleet workspace worker', () => {
  // 20 s: two real worker daemons over loopback WebSockets, one real upload and real file tools on both machines.
  it.live(
    'a placed workspace runs its file tools on the worker, edits persist between calls, and an unplaced thread stays local',
    () =>
      live(
        Effect.gen(function* () {
          const cluster = yield* startCluster({ workers: ['worker-1', 'worker-2'] })
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const source = yield* makeWorkspace([])
          const snapshot = yield* takeSnapshot(source.root)
          const placed = yield* cluster.placements.place({ workspaceId: 'ws-a', workerId: 'worker-1', epoch: 1, snapshot, thread: 'thread-a' })
          const root = yield* rootOf(cluster.homes, 'worker-1', 'ws-a', 1)
          assert.strictEqual(placed.root, root)
          assert.deepStrictEqual(placed.placement, { workspaceId: 'ws-a', workerId: 'worker-1', epoch: 1, thread: 'thread-a' })
          assert.include([...(cluster.seen.get('worker-1') ?? [])], 'ActivateWorkspace')

          // Two activities in a row: the second sees what the first wrote, on the worker, not on the home.
          const written = yield* asThread('thread-a', cluster.kernel.invoke(fsWrite, { path: 'notes/one.txt', content: 'first edit\n' }))
          assert.strictEqual(written.created, true)
          const read = yield* asThread('thread-a', cluster.kernel.invoke(fsRead, { path: 'notes/one.txt' }))
          assert.match(read.content, /first edit/u)
          assert.strictEqual(yield* fs.readFileString(path.join(root, 'notes', 'one.txt')), 'first edit\n')
          // The snapshot travelled with what it carried: the files beside the written one are here too.
          assert.deepStrictEqual((yield* fs.readDirectory(path.join(root, 'src'))).sort(), ['data.json', 'lib.mjs'])

          // A thread with no placement runs the same operation locally: the local fast path is unchanged, and it costs
          // the network nothing.
          const before = [...(cluster.seen.get('worker-1') ?? [])]
          const localWrite = yield* asThread('thread-local', cluster.kernel.invoke(fsWrite, { path: 'notes/local.txt', content: 'local\n' }), cluster.localRoot)
          assert.strictEqual(localWrite.created, true)
          assert.strictEqual(yield* fs.readFileString(path.join(cluster.localRoot, 'notes', 'local.txt')), 'local\n')
          assert.deepStrictEqual([...(cluster.seen.get('worker-1') ?? [])], before)
          assert.isFalse(yield* fs.exists(path.join(root, 'notes', 'local.txt')))

          // A path outside the staged root is refused by the worker's own resolver, and its typed error comes back as
          // the error the caller would have seen locally.
          const outside = yield* Effect.flip(asThread('thread-a', cluster.kernel.invoke(fsRead, { path: '../escape.txt' })))
          assert.strictEqual(outside._tag, 'PathOutsideWorkspace')

          // A path-dependent operation the placement does not carry is refused, never run against the home's stale copy.
          const unlisted = yield* Effect.flip(asThread('thread-a', cluster.kernel.invoke(fsApplyPatch, { patch: '*** Begin Patch\n*** End Patch\n' })))
          assert.strictEqual(unlisted._tag, 'OperationDenied')
          assert.include(unlisted._tag === 'OperationDenied' ? unlisted.reason : '', 'not routed')
          assert.isFalse(yield* fs.exists(path.join(cluster.localRoot, 'notes', 'one.txt')))
        }),
      ),
    deadline,
  )

  // 20 s: one real worker, two epochs of one workspace and a real upload between them.
  it.live(
    'a staged workspace cannot execute before its epoch is activated, and a stale epoch changes nothing',
    () =>
      live(
        Effect.gen(function* () {
          const cluster = yield* startCluster({ workers: ['worker-1'] })
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const source = yield* makeWorkspace([])
          const epochTwo = yield* takeSnapshot(source.root)
          yield* cluster.coordinator.stageWorkspace({ workerId: 'worker-1', workspaceId: 'ws-b', epoch: 2, snapshot: epochTwo })

          // Uploaded, and inert: nothing runs in a staged root.
          const notActive = yield* Effect.flip(
            cluster.coordinator.runWorkspaceOperation({
              workerId: 'worker-1',
              workspaceId: 'ws-b',
              epoch: 2,
              operation: 'workspace.root',
              input: {},
            }),
          )
          assert.strictEqual(notActive._tag, 'WorkspaceRefusal')
          assert.strictEqual(notActive._tag === 'WorkspaceRefusal' ? notActive.reason : '', 'not-active')
          const epochTwoRoot = yield* rootOf(cluster.homes, 'worker-1', 'ws-b', 2)
          assert.isFalse(yield* fs.exists(path.join(epochTwoRoot, 'notes')))

          yield* cluster.coordinator.activateWorkspace({ workerId: 'worker-1', workspaceId: 'ws-b', epoch: 2 })
          const written = yield* cluster.coordinator.runWorkspaceOperation({
            workerId: 'worker-1',
            workspaceId: 'ws-b',
            epoch: 2,
            operation: 'fs.write',
            input: { path: 'notes/epoch-two.txt', content: 'two\n' },
          })
          assert.strictEqual(written._tag, 'Output')
          assert.isTrue(yield* fs.exists(path.join(epochTwoRoot, 'notes', 'epoch-two.txt')))

          // A newer epoch takes the workspace over; the epoch it fenced can no longer read or write anything.
          const epochThree = yield* takeSnapshot(source.root)
          yield* cluster.coordinator.stageWorkspace({ workerId: 'worker-1', workspaceId: 'ws-b', epoch: 3, snapshot: epochThree })
          yield* cluster.coordinator.activateWorkspace({ workerId: 'worker-1', workspaceId: 'ws-b', epoch: 3 })
          const stale = yield* Effect.flip(
            cluster.coordinator.runWorkspaceOperation({
              workerId: 'worker-1',
              workspaceId: 'ws-b',
              epoch: 2,
              operation: 'fs.read',
              input: { path: 'notes/epoch-two.txt' },
            }),
          )
          assert.strictEqual(stale._tag === 'WorkspaceRefusal' ? stale.reason : '', 'stale-epoch')
          const epochThreeRoot = yield* rootOf(cluster.homes, 'worker-1', 'ws-b', 3)
          assert.isFalse(yield* fs.exists(path.join(epochThreeRoot, 'notes')))
          // The root the fenced epoch owned is reclaimed with it: a stale writer has nowhere to land, and the new epoch
          // starts from the upload alone rather than inheriting edits nobody accounted for.
          assert.isFalse(yield* fs.exists(epochTwoRoot))

          // So is a packet that would re-stage under the epoch it lost.
          const restage = yield* Effect.flip(cluster.coordinator.stageWorkspace({ workerId: 'worker-1', workspaceId: 'ws-b', epoch: 2, snapshot: epochTwo }))
          assert.strictEqual(restage._tag === 'WorkspaceRefusal' ? restage.reason : '', 'stale-epoch')
          // And the active epoch answers with the operation's own typed error, decoded back at home.
          const missing = yield* cluster.coordinator.runWorkspaceOperation({
            workerId: 'worker-1',
            workspaceId: 'ws-b',
            epoch: 3,
            operation: 'fs.read',
            input: { path: 'notes/epoch-two.txt' },
          })
          assert.strictEqual(missing._tag, 'Failed')
        }),
      ),
    deadline,
  )

  // 20 s: a real worker and a resumed upload.
  it.live(
    'a corrupt chunk writes nothing, and a resumed upload continues from the first chunk the worker lacks',
    () =>
      live(
        Effect.gen(function* () {
          const cluster = yield* startCluster({ workers: ['worker-1'] })
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const source = yield* makeWorkspace([])
          const snapshot = yield* takeSnapshot(source.root)
          const root = yield* rootOf(cluster.homes, 'worker-1', 'ws-c', 1)

          // A snapshot whose bytes no longer match their hash: the transport's own corruption, sent as a real chunk.
          const corrupt = { ...snapshot, readBlob: (hash: string) => Effect.map(snapshot.readBlob(hash), bytes => Uint8Array.from([...bytes].reverse())) }
          const refused = yield* Effect.flip(cluster.coordinator.stageWorkspace({ workerId: 'worker-1', workspaceId: 'ws-c', epoch: 1, snapshot: corrupt }))
          assert.strictEqual(refused._tag === 'WorkspaceRefusal' ? refused.reason : '', 'corrupt-chunk')
          assert.include(refused.hint, 'Re-send that chunk')
          assert.isFalse(yield* fs.exists(path.join(root, 'src')))

          // An upload that lost a file resumes at that file, not at the first chunk, and the rest of the root stays.
          yield* cluster.coordinator.stageWorkspace({ workerId: 'worker-1', workspaceId: 'ws-c', epoch: 1, snapshot })
          yield* fs.remove(path.join(root, 'src', 'data.json'))
          const resumed = yield* cluster.coordinator.stageWorkspace({ workerId: 'worker-1', workspaceId: 'ws-c', epoch: 1, snapshot })
          // One chunk per file in path order: the lost file is exactly the chunk the second upload starts at.
          const index = snapshot.manifest
            .map(entry => entry.path)
            .sort((left, right) => left.localeCompare(right))
            .indexOf('src/data.json')
          assert.isAtLeast(index, 1)
          assert.strictEqual(resumed.resumedFrom, index)
          assert.isTrue(yield* fs.exists(path.join(root, 'src', 'data.json')))

          yield* cluster.coordinator.activateWorkspace({ workerId: 'worker-1', workspaceId: 'ws-c', epoch: 1 })
          const read = yield* cluster.coordinator.runWorkspaceOperation({
            workerId: 'worker-1',
            workspaceId: 'ws-c',
            epoch: 1,
            operation: 'fs.read',
            input: { path: 'src/lib.mjs' },
          })
          assert.strictEqual(read._tag, 'Output')
        }),
      ),
    deadline,
  )

  // 20 s: two real workers, a refused frame and a request the home refuses to send.
  it.live(
    'an unlisted operation and a worker that does not hold the assignment are refused, and nothing is written',
    () =>
      live(
        Effect.gen(function* () {
          const cluster = yield* startCluster({ workers: ['worker-1', 'worker-2'] })
          const source = yield* makeWorkspace([])
          const snapshot = yield* takeSnapshot(source.root)
          yield* cluster.placements.place({ workspaceId: 'ws-d', workerId: 'worker-1', epoch: 1, snapshot, thread: 'thread-d' })

          const unlisted = yield* Effect.flip(
            cluster.coordinator.runWorkspaceOperation({
              workerId: 'worker-1',
              workspaceId: 'ws-d',
              epoch: 1,
              operation: 'fs.applyPatch',
              input: { patch: '*** Begin Patch\n*** End Patch\n' },
            }),
          )
          assert.strictEqual(unlisted._tag === 'WorkspaceRefusal' ? unlisted.reason : '', 'unsupported-operation')

          // A worker that never staged this workspace holds no root for it, so a mis-routed frame executes nothing.
          const foreign = yield* Effect.flip(
            cluster.coordinator.runWorkspaceOperation({
              workerId: 'worker-2',
              workspaceId: 'ws-d',
              epoch: 1,
              operation: 'workspace.root',
              input: {},
            }),
          )
          assert.strictEqual(foreign._tag === 'WorkspaceRefusal' ? foreign.reason : '', 'not-active')

          // The home refuses a placement another worker owns before it sends any frame at all.
          const misplaced = yield* Effect.flip(
            cluster.placements.run({
              placement: { workspaceId: 'ws-d', workerId: 'worker-2', epoch: 1 },
              operation: 'workspace.root',
              input: {},
            }),
          )
          assert.strictEqual(misplaced._tag, 'OperationDenied')
          // The frame the test sent by hand is the only one worker-2 ever saw: the refused placement sent none.
          assert.deepStrictEqual([...(cluster.seen.get('worker-2') ?? [])].filter(tag => tag === 'WorkspaceOp').length, 1)
        }),
      ),
    deadline,
  )

  // 20 s: a real worker that must receive no chunk at all.
  it.live(
    'a workspace over the staging budget is refused before any chunk reaches the worker',
    () =>
      live(
        Effect.gen(function* () {
          const cluster = yield* startCluster({ workers: ['worker-1'], maxStagedBytes: 16 })
          const source = yield* makeWorkspace([])
          const snapshot = yield* takeSnapshot(source.root)
          const refused = yield* Effect.flip(cluster.placements.place({ workspaceId: 'ws-e', workerId: 'worker-1', epoch: 1, snapshot, thread: 'thread-e' }))
          assert.strictEqual(refused._tag === 'WorkspaceRefusal' ? refused.reason : '', 'staging-incomplete')
          assert.include(refused._tag === 'WorkspaceRefusal' ? refused.message : '', 'staging budget')
          assert.notInclude([...(cluster.seen.get('worker-1') ?? [])], 'StageWorkspace')
          assert.isEmpty(yield* cluster.placements.placements)
        }),
      ),
    deadline,
  )
})

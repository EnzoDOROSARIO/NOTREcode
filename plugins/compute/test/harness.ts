import * as NodeCrypto from '@effect/platform-node/NodeCrypto'
import * as NodeServices from '@effect/platform-node/NodeServices'
import * as NodeSocket from '@effect/platform-node/NodeSocket'
import { inProcessComputePlugin } from '@maocode/compute-local'
import { type Coordinator, fleetPlugin, makeCoordinator } from '@maocode/fleet'
import { type KernelShape, makeKernel, type Plugin } from '@maocode/kernel'
import { memoryUsageStore, usagePlugin } from '@maocode/observability'
import { runsPlugin } from '@maocode/runs'
import { SqlitePlatform } from '@maocode/storage-sqlite'
import { ShellJobs, toolsCorePlugin, Workspace } from '@maocode/tools-core'
import { Effect, FileSystem, Layer, Path } from 'effect'
import type { ChildProcessSpawner } from 'effect/process'
import type { SqlClient } from 'effect/sql'
import { computePlugin, type ComputeOptions } from '../src/index.ts'

/** Provided once per test, as an entry point would. */
export const platformLayer = Layer.mergeAll(NodeServices.layer, NodeCrypto.layerDigest, NodeCrypto.layerSecureRandom, NodeSocket.layerWebSocketConstructor)

/** A scratch directory: the workspace a fleet.run snapshots, the sqlite file and the machine homes. */
export const scratch = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-compute-' })
  const workspace = path.join(root, 'workspace')
  yield* fs.makeDirectory(workspace, { recursive: true })
  yield* fs.writeFileString(path.join(workspace, 'hello.txt'), 'hello from the workspace\n')
  return { root, workspace, db: path.join(root, 'compute.sqlite'), homes: path.join(root, 'machines') }
})
export type Scratch = Effect.Success<typeof scratch>

/** One machine-hour at this rate is one dollar: easy to read in assertions. */
export const ratePerHour = 1_000_000

/**
 * One simulated process lifetime: the kernel, the runs journal and compute on `db`, fleet on a coordinator the caller
 * owns (so a second lifetime can reuse it, like workers reconnecting to the same server), and the in-process local
 * adapter. `extra` adds test seams (crash points, observers).
 */
export const boot = Effect.fn('compute test boot')(function* (input: {
  readonly dir: Scratch
  readonly coordinator: Coordinator
  readonly compute?: ComputeOptions
  /** Test seams and extra plugins; they may use the sqlite database (health, for one) or spawn processes. */
  readonly extra?: ReadonlyArray<Plugin<never> | Plugin<SqlClient.SqlClient> | Plugin<ChildProcessSpawner.ChildProcessSpawner>>
  /** The provider plugins; default the in-process local adapter. */
  readonly adapters?: ReadonlyArray<Plugin<FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner>>
}) {
  const services = yield* Layer.build(
    Layer.mergeAll(SqlitePlatform.node({ filename: input.dir.db }), Workspace.layer(input.dir.workspace), ShellJobs.layer, memoryUsageStore),
  )
  const kernel: KernelShape = yield* makeKernel([
    toolsCorePlugin(),
    fleetPlugin({ coordinator: input.coordinator }),
    runsPlugin({ lease: 2_000, heartbeat: 500 }),
    usagePlugin,
    computePlugin({ enrollTimeoutMs: 5_000, ...input.compute }),
    ...(input.adapters ?? [inProcessComputePlugin({ homeRoot: input.dir.homes, costMicrosPerHour: ratePerHour })]),
    ...(input.extra ?? []),
  ]).pipe(Effect.provideContext(services))
  return kernel
})

// A 1 MiB free-disk floor: the 8 GiB production default refuses every worker whose temp home sits on a small tmpfs.
export const coordinator = makeCoordinator({ leaseTtlMs: 10_000, heartbeatMs: 1_000, minFreeDiskBytes: 1024 * 1024 })

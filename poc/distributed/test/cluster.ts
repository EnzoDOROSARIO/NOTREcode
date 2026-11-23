import * as NodeCrypto from '@effect/platform-node/NodeCrypto'
import * as NodeServices from '@effect/platform-node/NodeServices'
import * as NodeSocket from '@effect/platform-node/NodeSocket'
import { Effect, FileSystem, Layer, Path } from 'effect'
import { Digest } from 'effect/crypto'
import { makeKernel } from '@maocode/kernel'
import { makeCoordinator } from '../src/coordinator.ts'
import type { CostModel, TestFile } from '../src/planner.ts'
import { fleetEnroll, makeDistributedTestsPlugin } from '../src/tests-plugin.ts'
import { runWorker } from '../src/worker.ts'
import { spawnWorkerProcess } from '../src/worker-process.ts'

export interface FixtureTest {
  readonly name: string
  /** Real busy-wait inside the test file. */
  readonly ms: number
  /** What the planner is told the file took last time; defaults to `ms`. Lets a test exercise a "big job" plan without paying for it. */
  readonly historicalMs?: number | undefined
  readonly fails?: boolean
}

const library = `import { createHash } from 'node:crypto'
// Busy-waits so the duration is real CPU time, then returns a value that depends only on the name.
export const work = (ms, name) => {
  const end = performance.now() + ms
  let spins = 0
  while (performance.now() < end) spins++
  return createHash('sha256').update(name).digest('hex').slice(0, 12)
}
`

export const testSource = (test: FixtureTest) =>
  `import { work } from '../src/lib.mjs'\nconsole.log('${test.fails ? 'not ok' : 'ok'} ${test.name} ' + work(${test.ms}, '${test.name}'))\nprocess.exit(${test.fails ? 1 : 0})\n`

/** Provided once per test, as an entry point would. */
export const platformLayer = Layer.mergeAll(NodeServices.layer, NodeCrypto.layerDigest, NodeCrypto.layerSecureRandom, NodeSocket.layerWebSocketConstructor)

const textEncoder = new TextEncoder()

export const expectedOutput = Effect.fn('fixture expected-output')(function* (test: FixtureTest) {
  const digest = yield* Digest.Digest
  const nameHash = yield* digest.digestHex(Digest.sha256, textEncoder.encode(test.name))
  return `${test.fails ? 'not ok' : 'ok'} ${test.name} ${nameHash.slice(0, 12)}`
})

export const testPath = (test: FixtureTest) => `tests/${test.name}.test.mjs`

/** A throwaway workspace: a shared library, one node script per test, and padding so snapshots have realistic weight. */
export const makeWorkspace = Effect.fn('fixture workspace')(function* (tests: ReadonlyArray<FixtureTest>) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-workspace-' })
  yield* fs.makeDirectory(path.join(root, 'tests'), { recursive: true })
  yield* fs.makeDirectory(path.join(root, 'src'), { recursive: true })
  yield* fs.makeDirectory(path.join(root, 'node_modules', 'ignored'), { recursive: true })
  yield* fs.writeFileString(path.join(root, 'package.json'), JSON.stringify({ name: 'fixture', type: 'module' }))
  yield* fs.writeFileString(path.join(root, 'src', 'lib.mjs'), library)
  yield* fs.writeFileString(
    path.join(root, 'src', 'data.json'),
    JSON.stringify({ rows: Array.from({ length: 2_000 }, (_, index) => ({ index, label: `row-${index}` })) }),
  )
  yield* fs.writeFileString(path.join(root, 'node_modules', 'ignored', 'index.js'), 'export {}')
  yield* Effect.forEach(tests, test => fs.writeFileString(path.join(root, testPath(test)), testSource(test)), { discard: true })
  const files: ReadonlyArray<TestFile> = tests.map(test => ({ path: testPath(test), historicalMs: test.historicalMs ?? test.ms }))
  return { root, files }
})

/**
 * A coordinator, the kernel and workers. `workers` run in this process (`runWorker` over a real loopback WebSocket, real
 * `node` test processes); `processes` are separate OS processes running `worker-main.ts`, and cost a Node boot each, so
 * only tests whose claim is cross-process (kill -9) ask for them. Leases are long by default so a loaded machine never
 * expires a live worker; the worker-loss test shortens them.
 */
export const startCluster = Effect.fn('cluster start')(function* (input: {
  readonly workers: number
  readonly processes?: number
  readonly leaseTtlMs?: number
  readonly heartbeatMs?: number
  readonly costModel?: CostModel | undefined
}) {
  const coordinator = yield* makeCoordinator({ leaseTtlMs: input.leaseTtlMs ?? 10_000, heartbeatMs: input.heartbeatMs ?? 1_000 })
  const kernel = yield* makeKernel([yield* makeDistributedTestsPlugin({ coordinator, costModel: input.costModel })])
  const enrollment = yield* kernel.invoke(fleetEnroll, { ttlMs: 60_000 })
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const homes = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-workers-' })
  const join = (workerId: string) => ({ url: enrollment.url, token: enrollment.token, workerId, homeDirectory: path.join(homes, workerId) })
  const processCount = input.processes ?? 0
  const processes = yield* Effect.forEach(
    Array.from({ length: processCount }, (_, index) => `process-${index + 1}`),
    workerId => spawnWorkerProcess(join(workerId)),
    { concurrency: 'unbounded' },
  )
  yield* Effect.forEach(
    Array.from({ length: input.workers }, (_, index) => `worker-${index + 1}`),
    workerId => Effect.forkScoped(Effect.scoped(runWorker({ ...join(workerId), slots: 1 }))),
    { discard: true },
  )
  yield* coordinator.awaitWorkers(input.workers + processCount)
  return { coordinator, kernel, processes, homes, enrollment, join }
})

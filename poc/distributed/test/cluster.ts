import { NodeCrypto, NodeServices } from '@effect/platform-node'
import { Effect, FileSystem, Layer, Path } from 'effect'
import { Digest } from 'effect/crypto'
import { makeKernel } from '@maocode/kernel'
import { makeCoordinator } from '../src/coordinator.ts'
import type { TestFile } from '../src/planner.ts'
import { fleetEnroll, makeDistributedTestsPlugin } from '../src/tests-plugin.ts'
import { spawnWorkerProcess } from '../src/worker-process.ts'

export interface FixtureTest {
  readonly name: string
  readonly ms: number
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
export const platformLayer = Layer.mergeAll(NodeServices.layer, NodeCrypto.layerDigest, NodeCrypto.layerSecureRandom)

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
  const files: ReadonlyArray<TestFile> = tests.map(test => ({ path: testPath(test), historicalMs: test.ms }))
  return { root, files }
})

export const startCluster = Effect.fn('cluster start')(function* (input: { readonly workers: number; readonly leaseTtlMs?: number }) {
  const coordinator = yield* makeCoordinator({ leaseTtlMs: input.leaseTtlMs ?? 600, heartbeatMs: 100 })
  const kernel = yield* makeKernel([yield* makeDistributedTestsPlugin({ coordinator })])
  const enrollment = yield* kernel.invoke(fleetEnroll, { ttlMs: 60_000 })
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const homes = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-workers-' })
  const workers = yield* Effect.forEach(
    Array.from({ length: input.workers }, (_, index) => `worker-${index + 1}`),
    workerId => spawnWorkerProcess({ url: enrollment.url, token: enrollment.token, workerId, homeDirectory: path.join(homes, workerId) }),
    { concurrency: 'unbounded' },
  )
  yield* coordinator.awaitWorkers(input.workers)
  return { coordinator, kernel, workers, homes }
})

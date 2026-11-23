import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Effect } from 'effect'
import { makeKernel } from '@maocode/kernel'
import { makeCoordinator } from '../src/coordinator.ts'
import type { TestFile } from '../src/planner.ts'
import { distributedTestsPlugin, fleetEnroll } from '../src/tests-plugin.ts'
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

export const expectedOutput = (test: FixtureTest) =>
  `${test.fails ? 'not ok' : 'ok'} ${test.name} ${createHash('sha256').update(test.name).digest('hex').slice(0, 12)}`

export const testPath = (test: FixtureTest) => `tests/${test.name}.test.mjs`

const scratch = (prefix: string) =>
  Effect.acquireRelease(
    Effect.sync(() => mkdtempSync(join(tmpdir(), prefix))),
    directory => Effect.sync(() => rmSync(directory, { recursive: true, force: true })),
  )

/** A throwaway workspace: a shared library, one node script per test, and padding so snapshots have realistic weight. */
export const makeWorkspace = (tests: ReadonlyArray<FixtureTest>) =>
  Effect.map(scratch('maocode-workspace-'), root => {
    mkdirSync(join(root, 'tests'), { recursive: true })
    mkdirSync(join(root, 'src'), { recursive: true })
    mkdirSync(join(root, 'node_modules', 'ignored'), { recursive: true })
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'fixture', type: 'module' }))
    writeFileSync(join(root, 'src', 'lib.mjs'), library)
    writeFileSync(join(root, 'src', 'data.json'), JSON.stringify({ rows: Array.from({ length: 2_000 }, (_, index) => ({ index, label: `row-${index}` })) }))
    writeFileSync(join(root, 'node_modules', 'ignored', 'index.js'), 'export {}')
    for (const test of tests) writeFileSync(join(root, testPath(test)), testSource(test))
    const files: ReadonlyArray<TestFile> = tests.map(test => ({ path: testPath(test), historicalMs: test.ms }))
    return { root, files }
  })

export const startCluster = Effect.fn('cluster start')(function* (input: { readonly workers: number; readonly leaseTtlMs?: number }) {
  const coordinator = yield* makeCoordinator({ leaseTtlMs: input.leaseTtlMs ?? 600, heartbeatMs: 100 })
  const kernel = yield* makeKernel([distributedTestsPlugin({ coordinator })])
  const enrollment = yield* kernel.invoke(fleetEnroll, { ttlMs: 60_000 })
  const homes = yield* scratch('maocode-workers-')
  const workers = yield* Effect.forEach(
    Array.from({ length: input.workers }, (_, index) => `worker-${index + 1}`),
    workerId => spawnWorkerProcess({ url: enrollment.url, token: enrollment.token, workerId, homeDirectory: join(homes, workerId) }),
    { concurrency: 'unbounded' },
  )
  yield* coordinator.awaitWorkers(input.workers)
  return { coordinator, kernel, workers, homes }
})

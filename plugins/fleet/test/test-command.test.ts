import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { ShellJobs, toolsCorePlugin, Workspace } from '@notrecode/tools-core'
import { Effect, FileSystem, Layer, Path } from 'effect'
import { type TestsRunOutput, testsRun } from '../src/contracts.ts'
import { fleetEnroll, fleetPlugin } from '../src/index.ts'
import { runWorker } from '../src/worker.ts'
import { live } from './cluster.ts'
import { makeTestCoordinator } from '../src/testing.ts'

/**
 * A program that is not `node <file>`: it takes the test path from its first argument and answers `ok` for the file
 * that has to pass and `no` for the other one. The verdict comes from the path rather than from the file's contents
 * because a fixture child may not import a Node builtin; the contents only have to be non-JavaScript, which is what
 * makes `node checks/a.check` die before it prints anything.
 */
const runner = `const file = process.argv[2]
const verdict = file.endsWith('/a.check') ? 'ok' : 'no'
console.log(\`ran \${file}: \${verdict}\`)
process.exit(verdict === 'ok' ? 0 : 1)
`

const files = [
  { path: 'checks/a.check', historicalMs: 1 },
  { path: 'checks/b.check', historicalMs: 1 },
]

/** One coordinator, one kernel with the test command, and one in-process worker over a real loopback socket. */
const startOne = Effect.fn('test-command cluster')(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-test-command-' })
  yield* fs.writeFileString(path.join(root, 'runner.mjs'), runner)
  yield* fs.makeDirectory(path.join(root, 'checks'), { recursive: true })
  yield* fs.writeFileString(path.join(root, 'checks', 'a.check'), 'ok')
  yield* fs.writeFileString(path.join(root, 'checks', 'b.check'), 'no')
  const coordinator = yield* makeTestCoordinator({ leaseTtlMs: 10_000, heartbeatMs: 1_000 })
  const setup = yield* Layer.build(Layer.merge(Workspace.layer('/test-command-installation'), ShellJobs.layer))
  const kernel = yield* makeKernel([toolsCorePlugin(), fleetPlugin({ coordinator, testCommand: [process.execPath, 'runner.mjs', '{file}'] })]).pipe(
    Effect.provide(setup),
  )
  const enrollment = yield* kernel.invoke(fleetEnroll, {})
  const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-test-command-worker-' })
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

  return { root, kernel }
})

/** `path exitCode ranOn output`, one line per result: what the configured command, and only it, can produce. */
const summary = (run: TestsRunOutput) => run.results.map(result => `${result.path} ${result.exitCode} ${result.ranOn} ${result.output.trim()}`)

describe('fleet test command', () => {
  it.live(
    'tests.run runs each file through the configured test command, here and on a worker',
    () =>
      live(
        Effect.gen(function* () {
          const { root, kernel } = yield* startOne()
          const input = { workspace: root, files, localSlots: 1 }

          const local = yield* kernel.invoke(testsRun, { ...input, placement: 'local' })
          assert.strictEqual(local.placement.chosen, 'local')
          assert.deepStrictEqual(summary(local), ['checks/a.check 0 local ran checks/a.check: ok', 'checks/b.check 1 local ran checks/b.check: no'])

          const remote = yield* kernel.invoke(testsRun, { ...input, placement: 'remote' })
          assert.strictEqual(remote.placement.chosen, 'remote')
          assert.deepStrictEqual(summary(remote), ['checks/a.check 0 worker-1 ran checks/a.check: ok', 'checks/b.check 1 worker-1 ran checks/b.check: no'])
        }),
      ),
    30_000,
  )
})

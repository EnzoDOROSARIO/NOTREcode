import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/**
 * What main-check reads as a red of main: `lander-main.ts failing-ids` on the shard's log, in the worktree the shard ran.
 * The log below is shaped like the run that named a red no run has (main check 63cc1af3): two real failures in vitest's
 * summary, and inside the second one's message the fake fleet of `tooling/land-shard` printing ` Test Files ` and a FAIL
 * line of its own, which closes the summary early and puts that line in `LanderTestLog.failingIds`'s answer. Only the ids
 * whose test file the tree still has are reds, as `lander-main.ts` reads a gate log.
 */

const esc = '\u001b'
const badge = (project: string) => `${esc}[30m${esc}[42m ${project} ${esc}[49m${esc}[39m`
const failLine = (id: string) => `${esc}[41m${esc}[1m FAIL ${esc}[22m${esc}[49m ${badge('unit')} ${id.replaceAll(' > ', `${esc}[2m > ${esc}[22m`)}`

const first = 'tooling/x/test/a.test.ts > a > goes red'
const second = 'plugins/y/test/b.test.ts > b > also red'

const unitLog = [
  ' RUN  v5.1.2 /home/lander/ci/shard-main-check',
  '',
  'stdout | tooling/land-shard/test/shard-unit.test.ts > the queue stub prints a fake run',
  ' FAIL  |unit| b.test.ts > it works',
  '',
  `${esc}[31m⎯⎯⎯⎯⎯⎯${esc}[39m${esc}[1m${esc}[41m Failed Tests 2 ${esc}[49m${esc}[22m${esc}[31m⎯⎯⎯⎯⎯⎯⎯${esc}[39m`,
  '',
  failLine(first),
  'AssertionError: expected false to be true',
  '⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/2]⎯',
  '',
  failLine(second),
  'AssertionError: ok   green: exit 0',
  '--- run2/emi.log',
  '=== batch 2 emi 1 files',
  ' FAIL  |unit| b.test.ts > it works',
  ' Test Files  1 failed | 0 passed (1)',
  '',
  ` ${esc}[2m Test Files ${esc}[22m ${esc}[1m${esc}[31m2 failed${esc}[39m${esc}[22m | 1 passed (3)`,
  '',
].join('\n')

describe('the reds main-check reads off a unit log', () => {
  it.effect(
    'names vitest’s two reds and not the FAIL line a shard printed of its own fake fleet',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
          const tree = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-main-check-reds-' })
          for (const id of [first, second]) {
            const file = path.join(tree, id.split(' > ')[0] ?? id)
            yield* fs.makeDirectory(path.dirname(file), { recursive: true })
            yield* fs.writeFileString(file, '')
          }
          const log = path.join(tree, 'tests.log')
          yield* fs.writeFileString(log, unitLog)
          const main = path.join(import.meta.dirname, '..', '..', '..', 'plugins/integration-queue/src/lander-main.ts')
          const child = yield* spawner.spawn(ChildProcess.make('node', [main, 'failing-ids', log], { cwd: tree, stdin: 'ignore' }))
          const [stdout, stderr, exitCode] = yield* Effect.all(
            [Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr)), child.exitCode],
            { concurrency: 'unbounded' },
          )
          assert.strictEqual(Number(exitCode), 0, stderr)
          assert.deepStrictEqual(
            stdout.split('\n').filter(line => line !== ''),
            [second, first],
          )
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    30_000,
  )
})

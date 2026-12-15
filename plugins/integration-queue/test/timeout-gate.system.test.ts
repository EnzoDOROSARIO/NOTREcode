import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { type CheckDefinition, checksRuns } from '@notrecode/project-checks/contracts'
import { Effect, Fiber, FileSystem, Path, Tracer } from 'effect'
import { integrationsEnqueue } from '../src/contracts.ts'
import { asThread, boot, collect, database, gateTracer, initRepo, platform, preparedThread } from './harness.ts'

/**
 * A gate is red only when something is wrong, and the one red a second look may explain away is the runner's own
 * per-test watchdog: a test that timed out says nothing about the code. `runChecks` reruns exactly that red, once, on
 * the same candidate, with the project's own `timeoutRerunArgs` (`checks.run`'s `isolatedTimeoutChecks`) — never a red
 * that mixes an assertion, an unhandled error, a killed run or a receipt that cannot prove it is watchdog-only, and
 * never through a cached pass.
 *
 * The reports below are Vitest 5.1.1's default reporter text, `ANSI` off, the shape this checkout's parser proves.
 * The check is `/bin/sh` printing the report, so these run the real pipeline against a real repository.
 */

/** One failing test whose first error is the runner's watchdog: the only red a rerun may explain. */
const timeoutOnlyReport = [
  '',
  ' RUN  v5.1.1 /repo/app',
  '',
  ' ❯ |unit| src/hang.test.ts (2 tests | 1 failed) 1.2s',
  '   × waits for a promise that never settles 1.2s',
  '   ✓ settles 1ms',
  '',
  '⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯',
  '',
  ' FAIL  |unit| src/hang.test.ts > waits for a promise that never settles',
  'TestTimeoutError: Test timed out in 200ms.',
  ' ❯ src/hang.test.ts:2:1',
  '',
  ' Test Files  1 failed (1)',
  '      Tests  1 failed | 1 passed (2)',
  '',
  '',
].join('\n')

/** The same run with one assertion failure beside the timeout: a red a rerun cannot explain away. */
const mixedReport = [
  '',
  ' RUN  v5.1.1 /repo/app',
  '',
  ' ❯ |unit| src/hang.test.ts (1 test | 1 failed) 320ms',
  '   × waits 320ms',
  ' ❯ |unit| src/math.test.ts (1 test | 1 failed) 4ms',
  '   × rounds half up 4ms',
  '',
  '⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯',
  '',
  ' FAIL  |unit| src/hang.test.ts > waits',
  'TestTimeoutError: Test timed out in 200ms.',
  ' ❯ src/hang.test.ts:2:1',
  '',
  ' FAIL  |unit| src/math.test.ts > rounds half up',
  'AssertionError: expected 2 to be 3 // Object.is equality',
  ' ❯ src/math.test.ts:7:20',
  '',
  ' Test Files  2 failed (2)',
  '      Tests  2 failed (2)',
  '',
  '',
].join('\n')

/** A check that prints `report` from `$1` and exits 1: the gate's red, in the reporter's own words. */
const prints = (report: string): ReadonlyArray<string> => ['-c', 'cat "$1"; exit 1', 'sh', report]

/** A check whose isolated rerun prints `report` and exits 1: a red that survives the second look. */
const rerunsPrinting = (report: string): ReadonlyArray<string> => ['-c', 'cat "$1"; exit 1', 'sh', report]

/** A check whose isolated rerun passes: the timeout did not reproduce. */
const rerunsGreen: ReadonlyArray<string> = ['-c', 'exit 0', 'sh']

/** A scratch directory holding the reports, plus the paths the checks read. */
const scratch = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-timeout-gate-' })

  const write = (name: string, text: string) =>
    Effect.gen(function* () {
      const target = path.join(root, name)
      yield* fs.writeFileString(target, text)

      return target
    })
  return { timesReport: yield* write('timeout-only.txt', timeoutOnlyReport), mixedReport: yield* write('mixed.txt', mixedReport) }
})

/** A project whose one declared check is `test`, run in the thread's workspace. */
const testCheck = (input: { readonly args: ReadonlyArray<string>; readonly timeoutRerunArgs?: ReadonlyArray<string> }): CheckDefinition => {
  const check: CheckDefinition = { id: 'test', command: '/bin/sh', args: [...input.args] }
  return input.timeoutRerunArgs === undefined ? check : { ...check, timeoutRerunArgs: [...input.timeoutRerunArgs] }
}

/** Boots a queue with `checks`, prepares one thread, enqueues it and waits for the entry to settle. */
const settleOne = (input: {
  readonly root: string
  readonly checks: ReadonlyArray<CheckDefinition>
  readonly batchSize?: number
  readonly tracer?: Tracer.Tracer
}) =>
  Effect.gen(function* () {
    const kernel = yield* boot({ filename: yield* database, declared: input.checks, batchSize: input.batchSize ?? 1 })
    const thread = yield* preparedThread(kernel, { root: input.root, title: 'gate', file: 'g.txt', content: 'g\n', message: 'adds g.txt' })
    const watched = yield* collect(kernel, 1)
    yield* kernel.invoke(integrationsEnqueue, { thread: thread.id }).pipe(withInvocation(asThread(thread.id)))
    const outcome = yield* Fiber.join(watched)
    const entry = [...outcome.latest.values()][0]
    const receipts = yield* kernel.invoke(checksRuns, { threadId: thread.id })

    return { entry, receipts, kernel, thread }
  })

const ranAlone = (receipts: ReadonlyArray<{ readonly results: ReadonlyArray<{ readonly isolation?: 'isolated' | undefined }> }>) =>
  receipts.some(receipt => receipt.results.some(result => result.isolation === 'isolated'))

describe('integration queue (timeout-only gate)', () => {
  it.live(
    'lands an entry whose only red was the runner watchdog, after one isolated rerun on the same candidate',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { root } = yield* initRepo
          const reports = yield* scratch
          const { entry, receipts } = yield* settleOne({
            root,
            checks: [testCheck({ args: prints(reports.timesReport), timeoutRerunArgs: rerunsGreen })],
          })

          assert.strictEqual(entry?.status, 'landed', entry?.note ?? undefined)
          assert.deepStrictEqual([...(entry?.failedChecks ?? [])], ['test'], 'the entry names the check the rerun explained')
          assert.include(entry?.note ?? '', 'landed with a flake: test', 'the landing says a rerun decided it')
          assert.lengthOf(receipts, 2, 'the gate ran once, then the rerun once')
          assert.strictEqual(receipts[0]?.status, 'passed', 'the rerun, newest first, passed')
          assert.isTrue(ranAlone(receipts), 'the rerun used the configured timeoutRerunArgs')
          assert.strictEqual(receipts[0]?.revision, receipts[1]?.revision, 'both receipts describe the same candidate')
          assert.strictEqual(entry?.checkRunId, receipts[0]?.id, 'the landing points at the receipt that passed')
        }),
      ).pipe(Effect.provide(platform)),
    120_000,
  )

  it.live(
    'refuses a red that mixes a timeout with an assertion, without rerunning anything',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { root } = yield* initRepo
          const reports = yield* scratch
          const { entry, receipts } = yield* settleOne({
            root,
            checks: [testCheck({ args: prints(reports.mixedReport), timeoutRerunArgs: rerunsGreen })],
          })

          assert.strictEqual(entry?.status, 'refused', entry?.note ?? undefined)
          assert.deepStrictEqual([...(entry?.failedChecks ?? [])], ['test'])
          assert.lengthOf(receipts, 1, 'a mixed red is not a timeout: no rerun ran')
          assert.isFalse(ranAlone(receipts))
          assert.strictEqual(entry?.checkRunId, receipts[0]?.id, 'the refusal keeps the receipt that decided it')
          assert.include(entry?.note ?? '', 'test failed', 'the verdict names the check that failed')
          assert.include(receipts[0]?.results[0]?.output ?? '', 'AssertionError', 'the receipt keeps the assertion beside the timeout')
        }),
      ).pipe(Effect.provide(platform)),
    120_000,
  )

  it.live(
    'refuses a run the watchdog killed, even when the rerun would pass',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { root } = yield* initRepo
          const reports = yield* scratch
          const { entry, receipts } = yield* settleOne({
            root,
            checks: [
              {
                id: 'test',
                command: '/bin/sh',
                args: ['-c', 'cat "$1"; sleep 30', 'sh', reports.timesReport],
                timeoutMs: 1_000,
                timeoutRerunArgs: rerunsGreen,
              },
            ],
          })

          assert.strictEqual(entry?.status, 'refused', entry?.note ?? undefined)
          assert.deepStrictEqual([...(entry?.failedChecks ?? [])], ['test'])
          assert.lengthOf(receipts, 1, 'a killed run has no report to prove it was a timeout, so it is not rerun')
          assert.isNull(receipts[0]?.results[0]?.tests, 'a killed run keeps no test report')
        }),
      ).pipe(Effect.provide(platform)),
    120_000,
  )

  it.live(
    'refuses when the isolated rerun is red too, and keeps the receipt the gate decided on',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { root } = yield* initRepo
          const reports = yield* scratch
          const { entry, receipts } = yield* settleOne({
            root,
            checks: [testCheck({ args: prints(reports.timesReport), timeoutRerunArgs: rerunsPrinting(reports.timesReport) })],
          })

          assert.strictEqual(entry?.status, 'refused', entry?.note ?? undefined)
          assert.lengthOf(receipts, 2, 'the gate and its one rerun')
          assert.strictEqual(receipts[0]?.status, 'failed', 'newest first: the rerun also went red')
          assert.deepStrictEqual([...(entry?.failedChecks ?? [])], ['test'])
          assert.strictEqual(entry?.checkRunId, receipts[1]?.id, 'the refusal keeps the original receipt, not the rerun')
        }),
      ).pipe(Effect.provide(platform)),
    120_000,
  )

  it.live(
    'refuses when the candidate moved between the gate and its rerun, however green the rerun was',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { root } = yield* initRepo
          const reports = yield* scratch
          const { entry, receipts } = yield* settleOne({
            root,
            checks: [
              {
                id: 'test',
                // A check that writes a commit moves the workspace revision: the rerun then starts on another candidate.
                command: '/bin/sh',
                args: [
                  '-c',
                  'jj --no-pager new -m moved --config user.name=t --config user.email=t@t >/dev/null 2>&1; cat "$1"; exit 1',
                  'sh',
                  reports.timesReport,
                ],
                timeoutRerunArgs: rerunsGreen,
              },
            ],
          })

          assert.strictEqual(entry?.status, 'refused', entry?.note ?? undefined)
          assert.lengthOf(receipts, 2, 'the rerun ran, and is the evidence of the move')
          assert.strictEqual(receipts[0]?.status, 'passed', 'the rerun itself passed')
          assert.notStrictEqual(receipts[0]?.revision, receipts[1]?.revision, 'on another revision than the gate read')
          assert.include(entry?.note ?? '', 'candidate moved', 'the verdict says the proof describes two trees')
        }),
      ).pipe(Effect.provide(platform)),
    120_000,
  )

  it.live(
    'still bisects a batch of four whose red is not a proven timeout, and records no rerun',
    () => {
      const gates = gateTracer()
      return Effect.scoped(
        Effect.gen(function* () {
          const { root } = yield* initRepo
          const reports = yield* scratch
          const filename = yield* database
          const checks = [testCheck({ args: prints(reports.mixedReport), timeoutRerunArgs: rerunsGreen })]
          const queueing = yield* boot({ filename, declared: checks, batchSize: 4, paused: true })
          const prepared = yield* Effect.forEach(
            ['one', 'two', 'three', 'four'],
            title => preparedThread(queueing, { root, title, file: `${title}.txt`, content: `${title}\n`, message: `adds ${title}.txt` }),
            { concurrency: 1 },
          )
          yield* Effect.forEach(prepared, thread => queueing.invoke(integrationsEnqueue, { thread: thread.id }).pipe(withInvocation(asThread(thread.id))), {
            discard: true,
            concurrency: 1,
          })

          const kernel = yield* boot({ filename, declared: checks, batchSize: 4 })
          const watched = yield* collect(kernel, 4)
          const outcome = yield* Fiber.join(watched)

          const settled = [...outcome.latest.values()]
          assert.deepStrictEqual(
            settled.map(entry => entry.status),
            ['refused', 'refused', 'refused', 'refused'],
            'a red no receipt proves is watchdog-only refuses every entry it touched',
          )
          const gates_ = gates.gates()
          assert.deepStrictEqual(gates_[0], { batch: 4, depth: 0 }, 'the whole batch was gated once, at depth 0')
          assert.isAbove(gates_.length, 1, 'a red no rerun can explain is still bisected by prefix')
          assert.deepStrictEqual(gates_[1], { batch: 2, depth: 0 }, 'the bisection probes the first half, as before')
          for (const entry of settled) {
            const receipts = yield* kernel.invoke(checksRuns, { threadId: entry.thread })
            assert.isFalse(ranAlone(receipts), 'no receipt of a mixed red came from an isolated rerun')
          }
        }),
      ).pipe(Effect.provide(platform), Effect.provideService(Tracer.Tracer, gates.tracer))
    },
    120_000,
  )
})

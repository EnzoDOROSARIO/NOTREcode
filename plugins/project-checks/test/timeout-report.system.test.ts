import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { uiHostPlugin } from '@notrecode/runtime-contracts/ui-host'
import { contribute } from '@notrecode/kernel/contribution'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { workspaceRoot } from '@notrecode/tools-core/contracts'
import { workspacesRevision } from '@notrecode/workspace/contracts'
import { Effect, FileSystem, Path, Schema, type Scope } from 'effect'
import type { CheckDefinition } from '../src/contracts.ts'
import { checksRun, projectChecksPlugin, type ProjectChecksOptions } from '../src/index.ts'
import { TestReport } from '../src/report.ts'
import { runCheck } from '../src/runner.ts'

/**
 * Timeout-only evidence: a red check that is nothing but the runner's own per-test watchdog is told apart from every
 * other red, without turning a gate green. The delimiters are the ones Vitest 5.1.1, the version this checkout pins,
 * prints (`TestTimeoutError: Test timed out in 200ms.` as a failure block's first error, ` Failed Suites `,
 * ` Uncaught Exception ` and an `Errors` tally next to the test tallies); anything the parser cannot prove is negative.
 * `land-git.sh:62–70` (owner fleet lander) is the behaviour being carried over: rerun the file alone, never treat a
 * timeout as a pass.
 */

/** One failing test whose first error is the runner's watchdog; Vitest 5.1.1 default reporter, ANSI off. */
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
  'If this is a long-running test, pass a timeout value as the last argument or configure it globally with "testTimeout".',
  ' ❯ src/hang.test.ts:2:1',
  "      1| import { it } from 'vitest'",
  "      2| it('waits for a promise that never settles', async () => { await new Promise(() => {}) })",
  '       | ^',
  '      3|',
  '',
  '⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯',
  '',
  '',
  ' Test Files  1 failed (1)',
  '      Tests  1 failed | 1 passed (2)',
  '   Start at  22:15:17',
  '   Duration  602ms (tests 82%, import 9%, transform 6%, worker 3%)',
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

const vitestBin = await Effect.runPromise(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const candidate = path.join(globalThis.process.cwd(), 'node_modules', '.bin', 'vitest')
    const exists = yield* fs.exists(candidate).pipe(Effect.orElseSucceed(() => false))

    return exists ? candidate : undefined
  }).pipe(Effect.provide(NodeServices.layer)),
)

const agent = (thread: string): Invocation => ({
  participant: { id: 'agent:coder', kind: 'agent', onBehalfOf: { id: 'alice', kind: 'human' } },
  scope: { thread },
  correlationId: 'run-1',
})

/** The one directory plugin `checks.run` needs: `workspace.root`, and a revision nothing moves here. */
const workspace = (root: string) =>
  definePlugin({
    id: 'workspace-fixture',
    version: '1.0.0',
    operations: [workspaceRoot, workspacesRevision],
    setup: Effect.succeed([
      contribute(workspaceRoot).impl({ name: 'fixture', strength: 'default', run: () => Effect.succeed({ root }) }),
      contribute(workspacesRevision).impl({
        name: 'fixture',
        strength: 'default',
        run: () => Effect.succeed({ changeId: 'c', commitId: 'r1', repos: [] }),
      }),
    ]),
  })

const withChecks = <A, E>(
  options: ProjectChecksOptions,
  body: (context: { readonly kernel: KernelShape; readonly root: string }) => Effect.Effect<A, E, Scope.Scope | FileSystem.FileSystem | Path.Path>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-timeout-' })
    return yield* Effect.gen(function* () {
      const kernel = yield* makeKernel([uiHostPlugin(), workspace(root), projectChecksPlugin(options)])
      return yield* body({ kernel, root })
    }).pipe(Effect.provide(SqlitePlatform.node({ filename: path.join(root, 'checks.db') })))
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

/** A check that runs `script` in `/bin/sh` (absolute, no PATH lookup); `$1` is `argument`. */
const sh = (id: string, script: string, extra: Partial<CheckDefinition> = {}, argument = ''): CheckDefinition => ({
  id,
  command: '/bin/sh',
  args: ['-c', script, 'sh', argument],
  ...extra,
})

/** A scratch Vitest project: the config and the test files a real `vitest run` needs, and nothing else. */
const vitestProject = (files: { readonly [name: string]: string }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-vitest-' })
    const written = {
      'vitest.config.mjs': "export default { test: { include: ['*.test.ts'], testTimeout: 150, hookTimeout: 150 } }\n",
      ...files,
    }
    yield* Effect.forEach(Object.entries(written), ([name, content]) => fs.writeFileString(path.join(root, name), content), {
      discard: true,
    })

    return root
  })

const runVitest = (root: string, outputTail: number) => runCheck({ check: { id: 'test', command: vitestBin ?? '', args: ['run'] }, cwd: root, outputTail })

/** Every test here spawns real processes and writes a temp directory: one Node platform, provided once per test. */
const real = <A, E, R>(effect: Effect.Effect<A, E, R>) => effect.pipe(Effect.scoped, Effect.provide(NodeServices.layer))

describe('timeout-only evidence', () => {
  it('marks a complete report whose every failure is the runner watchdog', () => {
    const report = TestReport.parse(timeoutOnlyReport)
    assert.deepStrictEqual(report?.tests, { passed: 1, failed: 1, skipped: 0, total: 2 })
    assert.deepStrictEqual(
      report?.failures.map(failure => failure.name),
      ['waits for a promise that never settles'],
    )
    assert.isTrue(report?.timeoutOnly, 'one watchdog failure covers the whole failed tally')
  })

  it('marks nothing when an assertion failure sits beside the timeout', () => {
    const report = TestReport.parse(mixedReport)
    assert.strictEqual(report?.tests.failed, 2)
    assert.isUndefined(report?.timeoutOnly, 'two failures, only one of them a timeout')
  })

  it('marks nothing when the stream was truncated, so the tally cannot be trusted', () => {
    const truncated = `… (12890 bytes dropped)\n${timeoutOnlyReport}`
    const report = TestReport.parse(truncated)
    assert.strictEqual(report?.tests.failed, 1, 'the kept tail still parses')
    assert.isUndefined(report?.timeoutOnly)
  })

  it('marks nothing when the failed tally is not exactly covered by unique named blocks', () => {
    const block = (name: string) =>
      [` FAIL  |unit| src/hang.test.ts > ${name}`, 'TestTimeoutError: Test timed out in 200ms.', ' ❯ src/hang.test.ts:2:1'].join('\n')
    const duplicate = [
      ' ❯ |unit| src/hang.test.ts (1 test | 1 failed) 300ms',
      '',
      '⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯',
      '',
      block('waits'),
      '',
      block('waits'),
      '',
      ' Test Files  1 failed (1)',
      '      Tests  1 failed (1)',
    ].join('\n')
    assert.isUndefined(TestReport.parse(duplicate)?.timeoutOnly, 'the same test reported twice proves nothing')

    const capped = [
      ' ❯ |unit| src/many.test.ts (60 tests | 60 failed) 2s',
      '',
      '⎯⎯⎯⎯⎯⎯ Failed Tests 60 ⎯⎯⎯⎯⎯⎯',
      '',
      ...Array.from({ length: 60 }, (_, index) =>
        [` FAIL  |unit| src/many.test.ts > case ${index}`, 'TestTimeoutError: Test timed out in 200ms.', ''].join('\n'),
      ),
      ' Test Files  1 failed (1)',
      '      Tests  60 failed (60)',
    ].join('\n')
    const cappedReport = TestReport.parse(capped)
    assert.strictEqual(cappedReport?.failures.length, 50, 'the kept blocks are capped')
    assert.isUndefined(cappedReport?.timeoutOnly, 'a capped list cannot cover the tally')

    const unnamed = [
      '_______________________________',
      '',
      '⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯',
      '',
      ' FAIL  |unit| src/broken.test.ts',
      'TestTimeoutError: Test timed out in 200ms.',
      '',
      ' Test Files  1 failed (1)',
      '      Tests  1 failed (1)',
    ].join('\n')
    assert.isUndefined(TestReport.parse(unnamed)?.timeoutOnly, 'a block with no test name is not a named failure')
  })

  it('marks nothing beside a failed suite, an unhandled error or an error tally', () => {
    const withSuite = [
      ' ❯ |unit| src/hang.test.ts (2 tests | 1 failed | 1 skipped) 300ms',
      '',
      '⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯',
      '',
      ' FAIL  |unit| src/hang.test.ts > waits',
      'TestTimeoutError: Test timed out in 200ms.',
      '',
      '⎯⎯⎯⎯⎯⎯ Failed Suites 1 ⎯⎯⎯⎯⎯⎯',
      '',
      ' FAIL  |unit| src/hook.test.ts [ src/hook.test.ts ]',
      'Error: setup boom',
      ' ❯ src/hook.test.ts:2:25',
      '',
      ' Test Files  2 failed (2)',
      '      Tests  1 failed | 1 skipped (2)',
    ].join('\n')
    assert.isUndefined(TestReport.parse(withSuite)?.timeoutOnly, 'a suite that failed to set up is not a timeout')

    const withUncaught = [
      ' ❯ |unit| src/hang.test.ts (1 test | 1 failed) 300ms',
      '',
      '⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯',
      '',
      ' FAIL  |unit| src/hang.test.ts > waits',
      'TestTimeoutError: Test timed out in 200ms.',
      '',
      'Vitest caught 1 unhandled error during the test run.',
      'This might cause false positive tests. Resolve unhandled errors to make sure your tests are not affected.',
      '',
      '⎯⎯⎯⎯⎯ Uncaught Exception ⎯⎯⎯⎯⎯',
      'Error: stray',
      '',
      ' Test Files  1 failed (1)',
      '      Tests  1 failed (1)',
      '     Errors  1 error',
    ].join('\n')
    assert.isUndefined(TestReport.parse(withUncaught)?.timeoutOnly, 'an unhandled error is a second red')
  })

  it('marks nothing for output that is not a Vitest report, or that only mentions a timeout', () => {
    assert.isNull(TestReport.parse('PASS src/x.test.ts\n\nTests: 1 failed, 1 passed, 2 total'))
    const fake = [
      ' ❯ |unit| src/hang.test.ts (1 test | 1 failed) 300ms',
      '',
      '⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯',
      '',
      ' FAIL  |unit| src/hang.test.ts > waits',
      'AssertionError: expected the timeout to fire but Test timed out never appeared',
      ' ❯ src/hang.test.ts:2:1',
      '',
      ' Test Files  1 failed (1)',
      '      Tests  1 failed (1)',
    ].join('\n')
    assert.isUndefined(TestReport.parse(fake)?.timeoutOnly, 'a message about a timeout is not a TestTimeoutError')
  })

  it.live('keeps the classified evidence with no output kept at all', () =>
    real(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-timeout-sh-' })
        const fixture = path.join(dir, 'report.txt')
        yield* fs.writeFileString(fixture, timeoutOnlyReport)
        const result = yield* runCheck({
          check: { id: 'test', command: '/bin/sh', args: ['-c', 'cat "$1"; exit 1', 'sh', fixture] },
          cwd: dir,
          outputTail: 0,
        })
        assert.strictEqual(result.status, 'failed')
        assert.strictEqual(result.output, '', 'the receipt keeps no output bytes')
        assert.isTrue(result.tests?.timeoutOnly, 'the classification is evidence of its own')
      }),
    ),
  )

  it.live('records a watchdog kill as timed-out, never as a test timeout', () =>
    real(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-timeout-kill-' })
        const fixture = path.join(dir, 'report.txt')
        yield* fs.writeFileString(fixture, timeoutOnlyReport)
        const result = yield* runCheck({
          check: { id: 'test', command: '/bin/sh', args: ['-c', 'cat "$1"; sleep 30', 'sh', fixture], timeoutMs: 1_000 },
          cwd: dir,
          outputTail: 4_000,
        })
        assert.strictEqual(result.status, 'timed-out')
        assert.isNull(result.tests, 'a killed run printed no complete report')
        assert.include(result.output, 'killed after 1000 ms')
        assert.strictEqual(result.isolation, undefined)
      }),
    ),
  )

  it.live('marks a real vitest run whose only failures are timeouts, even with no output kept', () =>
    real(
      Effect.gen(function* () {
        const root = yield* vitestProject({
          'hang.test.ts': [
            "import { it } from 'vitest'",
            "it('waits for a promise that never settles', async () => { await new Promise(() => {}) })",
            "it('settles', () => {})",
            '',
          ].join('\n'),
        })
        const result = yield* runVitest(root, 0)
        assert.strictEqual(result.status, 'failed')
        assert.strictEqual(result.output, '')
        assert.strictEqual(result.tests?.reporter, 'vitest')
        assert.strictEqual(result.tests?.tests.failed, 1)
        assert.isTrue(result.tests?.timeoutOnly, 'the only failure is the runner watchdog')
      }),
    ),
  )

  it.live('marks no real vitest run that mixes a timeout with an assertion or an unhandled error', () =>
    real(
      Effect.gen(function* () {
        const mixed = yield* vitestProject({
          'hang.test.ts': ["import { it } from 'vitest'", "it('waits', async () => { await new Promise(() => {}) })", ''].join('\n'),
          'math.test.ts': ["import { expect, it } from 'vitest'", "it('rounds half up', () => { expect(2).toBe(3) })", ''].join('\n'),
        })
        const mixedResult = yield* runVitest(mixed, 8_000)
        assert.strictEqual(mixedResult.tests?.tests.failed, 2)
        assert.isUndefined(mixedResult.tests?.timeoutOnly, 'an assertion failure is not a timeout')

        const unruly = yield* vitestProject({
          'hang.test.ts': ["import { it } from 'vitest'", "it('waits', async () => { await new Promise(() => {}) })", ''].join('\n'),
          // The test stays busy past the stray timer: a file that finishes first tears its worker down and
          // Vitest never reports the uncaught exception, which would make the run a genuine timeout-only red.
          'stray.test.ts': [
            "import { it } from 'vitest'",
            "it('passes', async () => { await new Promise(resolve => setTimeout(resolve, 60)) })",
            "setTimeout(() => { throw new Error('stray') }, 5)",
            '',
          ].join('\n'),
        })
        const unrulyResult = yield* runVitest(unruly, 8_000)
        assert.strictEqual(unrulyResult.tests?.tests.failed, 1)
        assert.isUndefined(unrulyResult.tests?.timeoutOnly, 'an unhandled error is not a timeout')
      }),
    ),
  )
})

describe('isolated timeout reruns', () => {
  it.live(
    'runs the configured alternate argv only for the named check and records the isolation',
    () =>
      withChecks(
        {
          checks: [sh('test', 'echo default-argv'), sh('lint', 'echo lint-argv', { timeoutRerunArgs: ['-c', 'echo single-worker-argv', 'sh'] })],
        },
        ({ kernel }) =>
          Effect.gen(function* () {
            const plain = yield* kernel.invoke(checksRun, { threadId: 't1' }).pipe(withInvocation(agent('t1')))
            assert.deepStrictEqual(
              plain.results.map(result => result.isolation),
              [undefined, undefined],
            )
            assert.include(plain.results[1]?.output ?? '', 'lint-argv')

            const isolated = yield* kernel.invoke(checksRun, { threadId: 't1', isolatedTimeoutChecks: ['lint'] }).pipe(withInvocation(agent('t1')))
            assert.deepStrictEqual(
              isolated.results.map(result => [result.checkId, result.isolation]),
              [
                ['test', undefined],
                ['lint', 'isolated'],
              ],
            )
            assert.include(isolated.results[1]?.output ?? '', 'single-worker-argv', 'the alternate argv ran')
            assert.notInclude(isolated.results[1]?.output ?? '', 'lint-argv')
            assert.include(isolated.results[0]?.output ?? '', 'default-argv', "another check's argv is unchanged")
            assert.strictEqual(isolated.status, 'passed')
          }),
      ),
    // Two /bin/sh processes per run, four in all.
    10_000,
  )

  it.live(
    'refuses an isolation request the configuration cannot serve before running anything',
    () =>
      withChecks(
        {
          checks: [
            sh('test', 'echo ran > ran.txt'),
            sh('lint', 'echo other', { timeoutRerunArgs: ['-c', 'echo isolated', 'sh'] }),
            sh('types', 'echo scoped', { paths: ['pkg'] }),
          ],
        },
        ({ kernel, root }) =>
          Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem
            const path = yield* Path.Path
            const noRerun = yield* Effect.flip(kernel.invoke(checksRun, { threadId: 't1', isolatedTimeoutChecks: ['test'] }).pipe(withInvocation(agent('t1'))))
            assert.strictEqual(noRerun._tag, 'CheckIsolationUnavailable')
            if (noRerun._tag === 'CheckIsolationUnavailable') {
              assert.include(noRerun.message, 'test')
              assert.include(noRerun.hint, 'timeoutRerunArgs')
            }
            const notSelected = yield* Effect.flip(
              kernel.invoke(checksRun, { threadId: 't1', isolatedTimeoutChecks: ['types'], changedPaths: ['apps/web/a.ts'] }).pipe(withInvocation(agent('t1'))),
            )
            assert.strictEqual(notSelected._tag, 'CheckIsolationUnavailable', 'a path-skipped check cannot be isolated')
            const unknown = yield* Effect.flip(kernel.invoke(checksRun, { threadId: 't1', isolatedTimeoutChecks: ['nope'] }).pipe(withInvocation(agent('t1'))))
            assert.strictEqual(unknown._tag, 'CheckIsolationUnavailable')
            assert.isFalse(yield* fs.exists(path.join(root, 'ran.txt')), 'nothing ran before the refusal')
          }),
      ),
    10_000,
  )

  it('keeps the new fields optional on a receipt stored before them', () => {
    const stored = JSON.stringify({
      id: 'r1',
      threadId: null,
      root: '/repo',
      revision: null,
      trigger: 'manual',
      by: 'human:alice',
      startedAt: 0,
      durationMs: 0,
      status: 'failed',
      summary: '0/1 passed · test failed (exit 1)',
      results: [
        {
          checkId: 'test',
          label: 'test',
          status: 'failed',
          required: true,
          exitCode: 1,
          startedAt: 0,
          durationMs: 0,
          output: '',
          tests: {
            reporter: 'vitest',
            files: { passed: 0, failed: 1, skipped: 0, total: 1 },
            tests: { passed: 0, failed: 1, skipped: 0, total: 1 },
            failures: [],
          },
        },
      ],
    })
    const decode = Schema.decodeUnknownSync(
      Schema.Struct({
        results: Schema.Array(
          Schema.Struct({
            isolation: Schema.optionalKey(Schema.Literal('isolated')),
            tests: Schema.NullOr(Schema.Struct({ timeoutOnly: Schema.optionalKey(Schema.Literal(true)) }).pipe(Schema.optionalKey)),
          }),
        ),
      }),
    )
    const decoded = decode(JSON.parse(stored))
    assert.strictEqual(decoded.results[0]?.isolation, undefined)
    assert.strictEqual(decoded.results[0]?.tests?.timeoutOnly, undefined)
  })
})

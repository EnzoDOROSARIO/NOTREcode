import { NodeServices } from '@effect/platform-node'
import { assert, describe, it } from '@effect/vitest'
import { agentStopCheck } from '@maocode/agent-loop/seams'
import { createRegistry, slotItemKey } from '@maocode/docklayout'
import { uiContributions } from '@maocode/docklayout/contracts'
import { layoutPlugin } from '@maocode/docklayout/plugin'
import { PluginUi } from '@maocode/docklayout/sources'
import { contribute, defineOperation, definePlugin, type Invocation, type KernelShape, makeKernel, withInvocation } from '@maocode/kernel'
import { toolsExposed } from '@maocode/mcp/contracts'
import { node } from '@maocode/storage-sqlite/node'
import { workspaceRoot } from '@maocode/tools-core/contracts'
import { workspacesRevision } from '@maocode/workspace-jj/contracts'
import { Effect, FileSystem, Option, Path, Ref, Schema, type Scope } from 'effect'
import type { CheckDefinition, CheckRun } from '../src/contracts.ts'
import { checksDone, checksGet, checksList, checksRun, checksRuns, operations, projectChecksPlugin, ProjectChecksOptions } from '../src/index.ts'
import { ChecksModel } from '../src/model.ts'
import { TestReport } from '../src/report.ts'

/** A check that runs `script` in /bin/sh (absolute, no PATH lookup); `$1` is `argument`. */
const sh = (id: string, script: string, extra: Partial<CheckDefinition> = {}, argument = ''): CheckDefinition => ({
  id,
  command: '/bin/sh',
  args: ['-c', script, 'sh', argument],
  ...extra,
})

const vitestFailure = [
  ' RUN  v5.1.1 /repo',
  '',
  ' ❯ |unit| src/math.test.ts (2 tests | 1 failed) 4ms',
  '',
  '⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯',
  '',
  ' FAIL  |unit| src/math.test.ts > math > rounds half up',
  'AssertionError: expected 2 to be 3 // Object.is equality',
  ' ❯ src/math.test.ts:7:20',
  '',
  ' Test Files  1 failed (1)',
  '      Tests  1 failed | 1 passed (2)',
].join('\n')

const agent = (thread: string): Invocation => ({
  participant: { id: 'agent:coder', kind: 'agent', onBehalfOf: { id: 'alice', kind: 'human' } },
  scope: { thread },
  correlationId: 'run-1',
})

const exposureBase = definePlugin({
  id: 'exposure-base',
  version: '1.0.0',
  operations: [toolsExposed],
  setup: Effect.succeed([contribute(toolsExposed).impl({ name: 'base', strength: 'default', run: () => Effect.succeed([]) })]),
})

/** The workspace a real workspace plugin would report: one directory, and a revision the test moves. */
const workspace = (root: string, revision: Ref.Ref<string>) =>
  definePlugin({
    id: 'workspace-fixture',
    version: '1.0.0',
    operations: [workspaceRoot, workspacesRevision, agentStopCheck, finishTask],
    setup: Effect.succeed([
      contribute(workspaceRoot).impl({ name: 'fixture', strength: 'default', run: () => Effect.succeed({ root }) }),
      contribute(workspacesRevision).impl({
        name: 'fixture',
        strength: 'default',
        run: () => Effect.map(Ref.get(revision), commitId => ({ changeId: 'c', commitId, repos: [] })),
      }),
      contribute(agentStopCheck).impl({ name: 'agent-loop', strength: 'default', run: () => Effect.succeed({ continue: false, reason: null }) }),
      contribute(finishTask).impl({ name: 'fixture', strength: 'default', run: () => Effect.succeed({ finished: true }) }),
    ]),
  })

/** Stands for `backlog.done` or `reviews.accept`: an operation a project can make wait for passing checks. */
const finishTask = defineOperation({
  id: 'demo.finish',
  kind: 'mutation',
  description: 'Marks a demo task finished.',
  input: Schema.Struct({ threadId: Schema.String }),
  output: Schema.Struct({ finished: Schema.Boolean }),
})

/** One kernel per test on a temp SQLite file: the layout, the workspace fixture and the plugin under test. */
const withChecks = <A, E>(
  options: ProjectChecksOptions,
  body: (context: {
    readonly kernel: KernelShape
    readonly root: string
    readonly revision: Ref.Ref<string>
  }) => Effect.Effect<A, E, Scope.Scope | FileSystem.FileSystem>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-checks-' })
    yield* fs.makeDirectory(path.join(root, 'pkg'))
    const revision = yield* Ref.make('r1')
    return yield* Effect.gen(function* () {
      const kernel = yield* makeKernel([exposureBase, layoutPlugin(), workspace(root, revision), projectChecksPlugin(options)])
      return yield* body({ kernel, root, revision })
    }).pipe(Effect.provide(node({ filename: path.join(root, 'checks.db') })))
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

describe('test report (adapted from @dshfiles/test-runs)', () => {
  it('reads the tallies and each failure with its message and location', () => {
    const report = TestReport.parse(vitestFailure)
    assert.deepStrictEqual(report?.files, { passed: 0, failed: 1, skipped: 0, total: 1 })
    assert.deepStrictEqual(report?.tests, { passed: 1, failed: 1, skipped: 0, total: 2 })
    assert.deepStrictEqual(report?.failures, [
      {
        file: 'src/math.test.ts',
        name: 'math > rounds half up',
        message: 'AssertionError: expected 2 to be 3 // Object.is equality',
        location: 'src/math.test.ts:7:20',
      },
    ])
    assert.isNull(TestReport.parse('tsc: 0 errors'))
  })
})

describe('checks operations', () => {
  it.live(
    'runs the declared checks in the thread workspace, records a receipt, and done follows the receipt and the revision',
    () =>
      withChecks(
        {
          checks: [
            sh('typecheck', 'pwd; echo 0 errors', { cwd: 'pkg' }),
            sh('test', `printf '%s\\n' "$1"; exit 1`, { label: 'Unit tests' }, vitestFailure),
            sh('lint', 'exit 3', { required: false }),
          ],
        },
        ({ kernel, root }) =>
          Effect.gen(function* () {
            const listed = yield* kernel.invoke(checksList, { threadId: 't1' })
            assert.deepStrictEqual(
              listed.checks.map(check => [check.id, check.required, check.last]),
              [
                ['typecheck', true, null],
                ['test', true, null],
                ['lint', false, null],
              ],
            )
            assert.strictEqual(listed.afterTurn, 'off')
            const before = yield* kernel.invoke(checksDone, { threadId: 't1' })
            assert.deepStrictEqual([before.done, before.reason], [false, 'no check receipt yet; run `mao checks run --thread t1`'])

            const failed = yield* kernel.invoke(checksRun, { threadId: 't1' }).pipe(withInvocation(agent('t1')))
            assert.strictEqual(failed.status, 'failed')
            assert.deepStrictEqual(
              failed.results.map(result => [result.checkId, result.status, result.exitCode]),
              [
                ['typecheck', 'passed', 0],
                ['test', 'failed', 1],
                ['lint', 'failed', 3],
              ],
            )
            assert.include(failed.results[0]?.output ?? '', `${root}/pkg`, 'cwd is resolved under the workspace root')
            assert.deepStrictEqual([failed.revision, failed.by, failed.trigger, failed.threadId], ['r1', 'agent:coder', 'manual', 't1'])
            assert.strictEqual(failed.summary, '1/3 passed · Unit tests failed (exit 1) · lint failed (exit 3)')
            assert.deepStrictEqual(failed.results[1]?.tests?.tests, { passed: 1, failed: 1, skipped: 0, total: 2 }, 'the Vitest report is parsed')

            const notDone = yield* kernel.invoke(checksDone, { threadId: 't1' })
            assert.deepStrictEqual([notDone.done, notDone.freshness], [false, 'current'])
            assert.include(notDone.reason, 'Unit tests failed')

            // Only the failing required check again: the receipt skips typecheck, so done still waits for a full run.
            const partial = yield* kernel.invoke(checksRun, { threadId: 't1', checks: ['lint'] })
            assert.include((yield* kernel.invoke(checksDone, { threadId: 't1' })).reason, 'skipped required checks typecheck, test')
            assert.strictEqual((yield* kernel.invoke(checksGet, { runId: partial.id })).results.length, 1)
            assert.deepStrictEqual(
              (yield* kernel.invoke(checksRuns, { threadId: 't1' })).map(run => run.id),
              [partial.id, failed.id],
              'newest first',
            )
            const unknown = yield* Effect.flip(kernel.invoke(checksRun, { threadId: 't1', checks: ['deploy'] }))
            assert.strictEqual(unknown._tag, 'NoChecksDeclared')
          }),
      ),
    // Spawns /bin/sh five times.
    10_000,
  )

  it.live(
    'a passing receipt goes stale when the workspace moves; a timed-out or missing command is recorded, not thrown',
    () =>
      withChecks({ checks: [sh('test', 'echo ok')] }, ({ kernel, revision }) =>
        Effect.gen(function* () {
          const passed = yield* kernel.invoke(checksRun, { threadId: 't2' })
          assert.strictEqual(passed.status, 'passed')
          assert.deepStrictEqual(
            [(yield* kernel.invoke(checksDone, { threadId: 't2' })).done, (yield* kernel.invoke(checksDone, { threadId: 't2' })).freshness],
            [true, 'current'],
          )
          yield* Ref.set(revision, 'r2')
          const stale = yield* kernel.invoke(checksDone, { threadId: 't2' })
          assert.deepStrictEqual([stale.done, stale.freshness], [false, 'stale'])
          assert.include(stale.reason, 'the workspace changed since the checks passed')
        }),
      ).pipe(
        Effect.andThen(
          withChecks(
            {
              checks: [
                sh('slow', 'exec /bin/sleep 5', { timeoutMs: 1_000 }),
                { id: 'missing', command: '/nonexistent/tool' },
                sh('escape', 'true', { cwd: '../..' }),
              ],
            },
            ({ kernel }) =>
              Effect.gen(function* () {
                const receipt = yield* kernel.invoke(checksRun, { threadId: 't3' })
                assert.deepStrictEqual(
                  receipt.results.map(result => result.status),
                  ['timed-out', 'error', 'error'],
                )
                assert.include(receipt.results[0]?.output ?? '', "raise this check's timeoutMs")
                assert.include(receipt.results[1]?.output ?? '', 'could not start')
                assert.include(receipt.results[2]?.output ?? '', 'leaves the workspace')
              }),
          ),
        ),
      ),
    // One check waits out its 1 s timeout on purpose.
    10_000,
  )

  it.live('verify after a turn keeps a failing turn going once, and requireFor refuses an agent until the checks pass', () =>
    withChecks({ checks: [sh('test', 'test -f done')], afterTurn: 'verify', requireFor: ['demo.finish'] }, ({ kernel, root }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const stop = { runId: 'run-1', threadId: 't4', agent: 'coder', step: 3, stopHookActive: false }
        const kept = yield* kernel.invoke(agentStopCheck, stop).pipe(withInvocation(agent('t4')))
        assert.isTrue(kept.continue)
        assert.include(kept.reason ?? '', 'Project checks failed before this turn could stop')
        const again = yield* kernel.invoke(agentStopCheck, { ...stop, stopHookActive: true }).pipe(withInvocation(agent('t4')))
        assert.isFalse(again.continue, 'a turn is kept going at most once')
        assert.deepStrictEqual(
          (yield* kernel.invoke(checksRuns, { threadId: 't4' })).map(run => [run.trigger, run.status]),
          [
            ['after-turn', 'failed'],
            ['after-turn', 'failed'],
          ],
        )

        const refused = yield* Effect.flip(kernel.invoke(finishTask, { threadId: 't4' }).pipe(withInvocation(agent('t4'))))
        assert.deepInclude(refused, { _tag: 'OperationDenied' })
        assert.include(JSON.stringify(refused), 'needs passing project checks')
        assert.isTrue((yield* kernel.invoke(finishTask, { threadId: 't4' })).finished, 'a person decides for themselves')

        yield* fs.writeFileString(`${root}/done`, '')
        const passed = yield* kernel.invoke(agentStopCheck, stop).pipe(withInvocation(agent('t4')))
        assert.isFalse(passed.continue)
        assert.isTrue((yield* kernel.invoke(finishTask, { threadId: 't4' }).pipe(withInvocation(agent('t4')))).finished)
      }),
    ),
  )

  it.live('the results card is contributed to timeline.card:checks.run and loads the receipt of its tool call', () =>
    withChecks({ checks: [sh('test', `printf '%s\\n' "$1"; exit 1`, {}, vitestFailure)] }, ({ kernel }) =>
      Effect.gen(function* () {
        const entries = yield* kernel.invoke(uiContributions, { slot: 'timeline.card:checks.run' })
        assert.deepStrictEqual(
          entries.map(entry => entry.id),
          ['project-checks.results-card'],
        )
        const registry = createRegistry()
        PluginUi.registerContributions({ registry, entries, builtins: {}, invoke: (operation, input) => kernel.invoke(operation, input) })
        const body = yield* Effect.promise(() => registry.load(slotItemKey({ slot: 'timeline.card:checks.run', id: 'project-checks.results-card' })))
        const receipt: CheckRun = yield* kernel.invoke(checksRun, { threadId: 't5' })
        const input = { threadId: 't5', callId: 'call-1' }
        const started = Option.getOrThrow(body?.init(input) ?? Option.none())
        const [failed] = yield* Effect.forEach(started.commands, command => command.effect)
        assert.deepInclude(failed, { _tag: 'Failed' }, 'no thread message carries call-1, so the card says what to do')
        const loaded = Option.getOrThrow(body?.update(started.state, { _tag: 'Loaded', receipt }, input) ?? Option.none())
        assert.nestedPropertyVal(loaded, 'state.receipt.status', 'failed')
        const rerun = Option.getOrThrow(body?.update(loaded.state, { _tag: 'RanAgain' }, input) ?? Option.none())
        assert.deepNestedInclude(rerun, { 'state.busy': true })
        const [again] = yield* Effect.forEach(rerun.commands, command => command.effect)
        assert.deepInclude(again, { _tag: 'Loaded' })
      }),
    ),
  )
})

describe('contracts', () => {
  it('says what done needs and keeps every input JSON-Schema encodable', () => {
    assert.deepStrictEqual(ChecksModel.done({ declared: [], run: null, currentRevision: null, threadId: null }).done, true)
    assert.strictEqual(ChecksModel.freshness(null, 'r1'), 'unknown')
    for (const operation of operations) {
      const document = Schema.toJsonSchemaDocument(operation.input)
      assert.isTrue(Schema.is(Schema.Record(Schema.String, Schema.Json))(document.schema), operation.id)
    }
    const decode = Schema.decodeUnknownExit(ProjectChecksOptions)
    assert.strictEqual(decode({ checks: [sh('test', 'true'), sh('test', 'false')] })._tag, 'Failure', 'check ids are unique')
    assert.strictEqual(decode({ checks: [sh('test', 'true')], afterTurn: 'verify' })._tag, 'Success')
  })
})

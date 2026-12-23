import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { projectChecksPlugin } from '@notrecode/project-checks'
import type { CheckDefinition } from '@notrecode/project-checks/contracts'
import { runsPlugin } from '@notrecode/runs'
import { SqlitePlatform } from '@notrecode/storage-sqlite'
import { threadsPlugin } from '@notrecode/threads'
import { toolsCorePlugin } from '@notrecode/tools-core'
import { workspacePlugin } from '@notrecode/workspace'
import { Effect, Fiber, FileSystem, Layer, Option, Path, Ref, Schema } from 'effect'
import { type IntegrationQueueOptions, integrationsEnqueue } from '../src/contracts.ts'
import { FlakeAdvice } from '../src/flake-advice.ts'
import { integrationQueuePlugin } from '../src/index.ts'
import { RefusalAdvice } from '../src/refusal-advice.ts'
import { asThread, collect, database, executable, gitEnvironment, initRepo, platform, preparedThread } from './harness.ts'

/**
 * The two second opinions the queue asks the `decide.ask` seam for: a check that failed in the gate and passed on the
 * isolated rerun (`integration-queue.flakeAdvice`), and an entry the gate refused (`integration-queue.refusalAdvice`).
 * The gate's verdict stands either way: the answer is a note on the entry, and nothing lands, refuses or requeues on it.
 *
 * What an answer means needs a judge and no repository. That a landing asks, records and keeps its verdict is shown once
 * with both settings on and once with both off, on real jj.
 */

/**
 * A rules judge standing in for `decide.ask`: no model, one deterministic answer per test. It is a real implementation of
 * the seam, loaded instead of `@notrecode/decide`, which is why the queue reaches the judge by operation id and depends on
 * no decide package.
 */
const RulesAsk = defineOperation({
  id: 'decide.ask',
  kind: 'mutation',
  description: 'A rules judge: answers what the test told it to, and records the questions it read.',
  input: Schema.Struct({
    question: Schema.String,
    criteria: Schema.String,
    evidence: Schema.optionalKey(Schema.String),
  }),
  output: Schema.Struct({
    /** A `decide.ask` answer is `pass` or `fail`; this judge can also say nothing, which the advice reads as abstain. */
    verdict: Schema.String,
    reason: Schema.String,
    decidedBy: Schema.String,
    model: Schema.NullOr(Schema.String),
    costMicros: Schema.Int,
  }),
})

/** The three fields of one question, as the judge saw them. */
interface Asked {
  readonly question: string
  readonly criteria: string
  readonly evidence: string
}

/** Answers `verdict` with `reason` and appends every question it was handed, so a test can read the wires. */
const rulesJudge = (options: { readonly asked: Ref.Ref<ReadonlyArray<Asked>>; readonly verdict: string; readonly reason: string }) =>
  definePlugin({
    id: 'integration-queue-test-judge',
    version: '0.0.0',
    operations: [RulesAsk],
    setup: Effect.succeed([
      contribute(RulesAsk).impl({
        name: 'rules',
        strength: 'default',
        run: input =>
          Ref.update(options.asked, previous => [...previous, { question: input.question, criteria: input.criteria, evidence: input.evidence ?? '' }]).pipe(
            Effect.as({ verdict: options.verdict, reason: options.reason, decidedBy: 'integration-queue-test/rules-judge', model: null, costMicros: 0 }),
          ),
      }),
    ]),
  })

/** A kernel with the judge and nothing else: what the advice makes of an answer. */
const judged = Effect.fn('advice test judge')(function* (verdict: string) {
  const asked = yield* Ref.make<ReadonlyArray<Asked>>([])
  const kernel = yield* makeKernel([rulesJudge({ asked, verdict, reason: 'because' })])

  return { asked, kernel }
})

describe('the advice on a flake', () => {
  const evidence = { checks: ['flaky'], size: 1, firstLine: 'timed out in 200ms' }
  const answerTo = (verdict: string) =>
    Effect.gen(function* () {
      const { asked, kernel } = yield* judged(verdict)

      return { advice: Option.map(yield* FlakeAdvice.ask(kernel, evidence), FlakeAdvice.text), asked: yield* Ref.get(asked) }
    }).pipe(Effect.scoped)

  it.effect('reads a pass as a flake, and shows the judge the check, the gate size and the printed line', () =>
    Effect.gen(function* () {
      const { advice, asked } = yield* answerTo('pass')
      assert.deepStrictEqual(advice, Option.some('A judge read the receipt and called it a flake: because'))
      assert.lengthOf(asked, 1)
      assert.include(asked[0]?.question ?? '', 'flaky, or a real failure', 'the question is the flake one')
      assert.include(asked[0]?.evidence ?? '', 'flaky failed once in a gate over 1 entry')
      assert.include(asked[0]?.evidence ?? '', 'timed out in 200ms')
    }),
  )

  it.effect('reads a fail as a real failure', () =>
    Effect.gen(function* () {
      assert.deepStrictEqual((yield* answerTo('fail')).advice, Option.some('A judge read the receipt and called it a real failure: because'))
    }),
  )

  it.effect('records nothing from a judge that abstains, or with no judge loaded', () =>
    Effect.gen(function* () {
      const { advice, asked } = yield* answerTo('not sure')
      assert.isTrue(Option.isNone(advice), 'an answer no verdict can be read from adds nothing')
      assert.lengthOf(asked, 1, 'the judge was asked and abstained')
      assert.isTrue(Option.isNone(yield* FlakeAdvice.ask(yield* makeKernel([]), evidence)))
    }).pipe(Effect.scoped),
  )

  it('is asked for one entry only, and only when the setting says so', () => {
    assert.isTrue(FlakeAdvice.due({ advice: 'decide', size: 1, flaky: ['flaky'] }))
    assert.isFalse(FlakeAdvice.due({ advice: 'off', size: 1, flaky: ['flaky'] }))
    assert.isFalse(FlakeAdvice.due({ advice: 'decide', size: 2, flaky: ['flaky'] }), 'a flake of a batch names no entry')
    assert.isFalse(FlakeAdvice.due({ advice: 'decide', size: 1, flaky: [] }))
  })
})

describe('the advice on a refusal', () => {
  const evidence = { checks: ['red'], size: 1, detail: 'AssertionError: expected 1 to be 2', paths: ['broken.txt'] }
  const answerTo = (verdict: string) =>
    Effect.gen(function* () {
      const { asked, kernel } = yield* judged(verdict)

      return { advice: Option.map(yield* RefusalAdvice.ask(kernel, evidence), RefusalAdvice.text), asked: yield* Ref.get(asked) }
    }).pipe(Effect.scoped)

  it.effect('reads a pass as caused by the change', () =>
    Effect.gen(function* () {
      const { advice, asked } = yield* answerTo('pass')
      assert.deepStrictEqual(advice, Option.some('A judge read the failure and called it caused by this change: because'))
      assert.lengthOf(asked, 1)
      assert.include(asked[0]?.question ?? '', 'cause this failing check', 'the question is the refusal one')
    }),
  )

  it.effect('reads a fail as unrelated to it', () =>
    Effect.gen(function* () {
      const { advice } = yield* answerTo('fail')
      assert.deepStrictEqual(advice, Option.some('A judge read the failure and called it unrelated to this change (a known baseline or a flake): because'))
    }),
  )

  it.effect('records nothing from a judge that abstains, or with no judge loaded', () =>
    Effect.gen(function* () {
      const { advice, asked } = yield* answerTo('not sure')
      assert.isTrue(Option.isNone(advice), 'an answer no verdict can be read from adds nothing')
      assert.lengthOf(asked, 1, 'the judge was asked and abstained')
      assert.isTrue(Option.isNone(yield* RefusalAdvice.ask(yield* makeKernel([]), evidence)))
    }).pipe(Effect.scoped),
  )

  it('is asked for a named failing check only, and only when the setting says so', () => {
    assert.isTrue(RefusalAdvice.due({ advice: 'decide', failed: ['red'] }))
    assert.isFalse(RefusalAdvice.due({ advice: 'off', failed: ['red'] }))
    assert.isFalse(RefusalAdvice.due({ advice: 'decide', failed: [] }))
  })
})

/**
 * The report Vitest 5.1.1 prints when its own per-test watchdog killed the only failing test: the gate reruns a red
 * only when the receipt proves this shape (`tests.timeoutOnly`), and this file stands in for the runner's reporter.
 */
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
  '⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯',
  '',
  '',
  ' Test Files  1 failed (1)',
  '      Tests  1 failed | 1 passed (2)',
  '',
  '',
].join('\n')

/**
 * One declared check for both outcomes: a tree with `broken.txt` always fails, any other fails its first run with
 * `timeoutOnlyReport` and passes the rerun of its `timeoutRerunArgs`. The marker lies outside every repository.
 */
const gateCheck = (files: { readonly marker: string; readonly report: string }): CheckDefinition => {
  const script = (firstRun: string) =>
    `test -f broken.txt && { echo "AssertionError: expected 1 to be 2"; exit 1; }; test -f "$1" && exit 0; touch "$1"; ${firstRun}exit 1`

  return {
    id: 'gate',
    command: '/bin/sh',
    args: ['-c', script('cat "$2"; '), 'gate', files.marker, files.report],
    timeoutRerunArgs: ['-c', script(''), 'gate', files.marker, files.report],
  }
}

/** Two threads through one queue, one after the other: a flake that lands and a red that is refused. */
const flakeThenRed = (options: IntegrationQueueOptions) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-advice-' })
    const report = path.join(directory, 'timeout-report.txt')
    yield* fs.writeFileString(report, timeoutOnlyReport)
    const asked = yield* Ref.make<ReadonlyArray<Asked>>([])
    const { root, command } = yield* initRepo
    const kernel = yield* makeKernelWithBus([
      runsPlugin(),
      threadsPlugin,
      workspacePlugin({ command, git: { command: yield* executable('git') }, environment: gitEnvironment }),
      toolsCorePlugin(),
      projectChecksPlugin({ checks: [gateCheck({ marker: path.join(directory, 'marker'), report })] }),
      // The answer a verdict could be reopened on: the flake is a real failure, the refusal is not this change's.
      rulesJudge({ asked, verdict: 'fail', reason: 'the judge disagrees' }),
      integrationQueuePlugin(options),
    ]).pipe(Effect.provideContext(yield* Layer.build(SqlitePlatform.node({ filename: yield* database }))))
    const settle = (file: string) =>
      Effect.gen(function* () {
        const thread = yield* preparedThread(kernel, { root, title: file, file, content: 'x\n', message: `adds ${file}` })
        const watched = yield* collect(kernel, file === 'broken.txt' ? 2 : 1)
        const queued = yield* kernel.invoke(integrationsEnqueue, { thread: thread.id }).pipe(withInvocation(asThread(thread.id)))

        return (yield* Fiber.join(watched)).latest.get(queued.id)
      })
    const flake = yield* settle('f.txt')
    const red = yield* settle('broken.txt')

    return { flake, red, asked: yield* Ref.get(asked) }
  })

describe.concurrent('the advice in a landing', () => {
  it.live(
    'off (the default) lands the flake and refuses the red as before, and asks no judge',
    () =>
      Effect.gen(function* () {
        const { flake, red, asked } = yield* flakeThenRed({})
        assert.strictEqual(flake?.status, 'landed', flake?.note ?? undefined)
        assert.include(flake?.note ?? '', 'landed with a flake: gate', 'the flake note is the one the rule wrote')
        assert.strictEqual(red?.status, 'refused', red?.note ?? undefined)
        assert.include(red?.note ?? '', 'gate failed alone: AssertionError: expected 1 to be 2')
        assert.notInclude(`${flake?.note ?? ''} ${red?.note ?? ''}`, 'judge', 'off records no advice')
        assert.lengthOf(asked, 0, 'off spends no tokens: decide.ask is never called')
      }).pipe(Effect.provide(platform)),
    // A real jj repository, two rebases, two gates and a landing: the budget of the spawned commands, not a sleep.
    60_000,
  )

  it.live(
    'a judge that disagrees is recorded on both entries, and the verdicts stand',
    () =>
      Effect.gen(function* () {
        const { flake, red, asked } = yield* flakeThenRed({ flakeAdvice: 'decide', refusalAdvice: 'decide' })
        assert.strictEqual(flake?.status, 'landed', 'a judge cannot gate a landing again')
        assert.deepStrictEqual([...(flake?.failedChecks ?? [])], ['gate'], 'the entry still names the check that flaked')
        assert.match(flake?.note ?? '', /landed with a flake: gate.*A judge read the receipt and called it a real failure: the judge disagrees/su)
        assert.strictEqual(red?.status, 'refused', 'a judge cannot requeue or land a refused entry')
        assert.deepStrictEqual([...(red?.failedChecks ?? [])], ['gate'])
        assert.match(
          red?.note ?? '',
          /gate failed alone: AssertionError: expected 1 to be 2.*A judge read the failure and called it unrelated to this change/su,
          'the refusal line stays first',
        )
        assert.lengthOf(asked, 2, 'asked once for each entry')
        assert.include(asked[0]?.evidence ?? '', 'gate failed once in a gate over 1 entry', 'the flake: the check and the size of its gate')
        assert.include(asked[1]?.evidence ?? '', 'AssertionError: expected 1 to be 2', 'the red: the line it printed')
        assert.include(asked[1]?.evidence ?? '', 'broken.txt', 'and the paths the change touched')
      }).pipe(Effect.provide(platform)),
    60_000,
  )
})

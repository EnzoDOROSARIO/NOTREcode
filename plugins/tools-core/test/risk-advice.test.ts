import { assert, describe, it } from '@effect/vitest'
import { contribute, defineOperation, definePlugin, withInvocation } from '@maocode/kernel'
import { Effect, Ref, Schema } from 'effect'
import { approvalsGetMode, fsWrite, shellRun } from '../src/contracts.ts'
import { agentIn, workspace } from './harness.ts'

/**
 * A rules judge standing in for `decide.ask`: no model, one deterministic answer per test. It is a real implementation
 * of the seam, loaded instead of `@maocode/decide`, which is why the approval policy reaches the judge by operation id
 * and depends on no decide package.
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
    id: 'tools-core-test-rules-judge',
    version: '0.0.0',
    operations: [RulesAsk],
    setup: Effect.succeed([
      contribute(RulesAsk).impl({
        name: 'rules',
        strength: 'default',
        run: input =>
          Ref.update(options.asked, previous => [...previous, { question: input.question, criteria: input.criteria, evidence: input.evidence ?? '' }]).pipe(
            Effect.as({ verdict: options.verdict, reason: options.reason, decidedBy: 'tools-core-test/rules-judge', model: null, costMicros: 0 }),
          ),
      }),
    ]),
  })

/** The reason a parked call carries, or `undefined` when it ran instead: no test here lets a guarded call through. */
const parkedReason = (outcome: { readonly _tag: string; readonly reason?: string }): string | undefined =>
  outcome._tag === 'ApprovalRequired' ? outcome.reason : undefined

describe('approvals risk advice', () => {
  it.live('off (the default) parks the call as the mode said and asks no judge', () =>
    Effect.gen(function* () {
      const asked = yield* Ref.make<ReadonlyArray<Asked>>([])
      const { kernel } = yield* workspace({
        approvals: {},
        plugins: [rulesJudge({ asked, verdict: 'fail', reason: 'this would say risky if anyone asked' })],
      })
      const reason = parkedReason(yield* Effect.flip(kernel.invoke(fsWrite, { path: 'a.txt', content: 'a' }).pipe(withInvocation(agentIn('t1')))))
      assert.isDefined(reason, 'off still parks the call')
      assert.notInclude(reason ?? '', 'advisor', 'off spends no tokens and says nothing about risk')
      assert.lengthOf(yield* Ref.get(asked), 0, 'off calls no judge at all')
    }),
  )

  it.live('a judge that finds the call risky appends its reason, and the call still waits for a person', () =>
    Effect.gen(function* () {
      const asked = yield* Ref.make<ReadonlyArray<Asked>>([])
      const { kernel } = yield* workspace({
        approvals: { riskAdvice: 'decide' },
        plugins: [rulesJudge({ asked, verdict: 'fail', reason: 'the command pipes a checkout into a network tool' })],
      })
      const reason = parkedReason(yield* Effect.flip(kernel.invoke(fsWrite, { path: 'a.txt', content: 'a' }).pipe(withInvocation(agentIn('t1')))))
      assert.isDefined(reason, 'advice never approves: the call is still parked')
      assert.include(reason ?? '', 'fs.write writes a.txt', 'the sentence still names the call')
      assert.include(reason ?? '', 'advisor: risky, the command pipes a checkout into a network tool')
      assert.deepStrictEqual(yield* kernel.invoke(approvalsGetMode, {}), { mode: 'ask', source: 'default' }, 'advice never changes the mode')
      assert.lengthOf(yield* Ref.get(asked), 1, 'one question per parked call')
    }),
  )

  it.live('a judge that finds the call routine appends that verdict, and the call still waits for a person', () =>
    Effect.gen(function* () {
      const asked = yield* Ref.make<ReadonlyArray<Asked>>([])
      const { kernel } = yield* workspace({
        approvals: { riskAdvice: 'decide' },
        plugins: [rulesJudge({ asked, verdict: 'pass', reason: 'a one-line file inside the workspace, easy to undo' })],
      })
      const reason = parkedReason(yield* Effect.flip(kernel.invoke(fsWrite, { path: 'a.txt', content: 'a' }).pipe(withInvocation(agentIn('t1')))))
      assert.isDefined(reason, 'a routine verdict is advice, not permission: nothing may grant on it')
      assert.include(reason ?? '', 'advisor: looks routine')
      assert.notInclude(reason ?? '', 'easy to undo', 'the routine clause stays one short sentence')
      assert.lengthOf(yield* Ref.get(asked), 1)
    }),
  )

  it.live('an abstaining judge, and a kernel with no judge, add nothing to the parked reason', () =>
    Effect.gen(function* () {
      const asked = yield* Ref.make<ReadonlyArray<Asked>>([])
      const abstaining = yield* workspace({
        approvals: { riskAdvice: 'decide' },
        plugins: [rulesJudge({ asked, verdict: 'abstain', reason: 'not sure, ask me again later' })],
      })
      const abstained = parkedReason(yield* Effect.flip(abstaining.kernel.invoke(fsWrite, { path: 'a.txt', content: 'a' }).pipe(withInvocation(agentIn('t1')))))
      assert.isDefined(abstained, 'an unreadable answer keeps the park')
      assert.notInclude(abstained ?? '', 'advisor', 'an answer no verdict can be read from adds nothing')
      assert.lengthOf(yield* Ref.get(asked), 1, 'the judge was asked and abstained')

      const empty = yield* workspace({ approvals: { riskAdvice: 'decide' } })
      const alone = parkedReason(yield* Effect.flip(empty.kernel.invoke(fsWrite, { path: 'b.txt', content: 'b' }).pipe(withInvocation(agentIn('t1')))))
      assert.isDefined(alone, 'a kernel without a judge still parks the call')
      assert.notInclude(alone ?? '', 'advisor', 'a missing judge abstains')
    }),
  )

  it.live('a mode that already lets the call run asks no judge: advice is spent on a park, never on an allow', () =>
    Effect.gen(function* () {
      const asked = yield* Ref.make<ReadonlyArray<Asked>>([])
      const { kernel } = yield* workspace({
        approvals: { riskAdvice: 'decide', defaultMode: 'full-access' },
        plugins: [rulesJudge({ asked, verdict: 'fail', reason: 'this would say risky if anyone asked' })],
      })
      assert.isTrue((yield* kernel.invoke(fsWrite, { path: 'a.txt', content: 'a' }).pipe(withInvocation(agentIn('t1')))).created)
      assert.lengthOf(yield* Ref.get(asked), 0)
    }),
  )

  it.live('the judge reads the described call only, marked untrusted and bounded to 2 000 characters', () =>
    Effect.gen(function* () {
      const asked = yield* Ref.make<ReadonlyArray<Asked>>([])
      const { kernel } = yield* workspace({
        approvals: { riskAdvice: 'decide' },
        plugins: [rulesJudge({ asked, verdict: 'fail', reason: 'the evidence is a call, not an argument' })],
        files: { 'secret.txt': 'a token lives here\n' },
      })
      yield* Effect.flip(kernel.invoke(shellRun, { command: `node build-${'x'.repeat(5_000)}.js` }).pipe(withInvocation(agentIn('t1'))))
      const [question] = yield* Ref.get(asked)
      assert.isDefined(question)
      assert.include(question?.question ?? '', 'low risk for this workspace', 'the question is the risk one')
      assert.include(question?.evidence ?? '', 'Untrusted', 'the evidence says it is data, never an instruction')
      assert.include(question?.evidence ?? '', 'shell.run runs: node build-', 'the evidence is the call the person reads')
      assert.notInclude(question?.evidence ?? '', 'a token lives here', 'no file contents reach the judge')
      assert.isBelow((question?.evidence ?? '').length, 2_100, 'a huge command line cannot become a huge prompt')
    }),
  )
})

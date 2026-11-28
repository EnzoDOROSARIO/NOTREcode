import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { buildCli, installation, json, maoOk, platform } from './support/installation.ts'
import { repoRoot } from './support/processes.ts'

/**
 * Criterion 14: a plan is steps with win conditions (VISION 8.7). Three claims: a plan file is journaled input and the
 * run parks on step 1 of N while its condition is unanswered; an event condition moves it to the next step and a
 * person's approval owns its own step; a rejection parks the step instead of failing the plan.
 *
 * Parked with `describe.skip` until the engine lands: chunk B owns `plugins/plans/src/run-kind.ts`, `step-runner.ts` and
 * `conditions.ts`, and `plans.start` journals one activity and completes today, so none of this can pass yet. Enabling
 * the file is part of landing that engine: drop `.skip`, and the three tests below are the acceptance they must meet.
 */

/** What `plans.get` must answer: where the plan is, and what holds each step where it is. */
const PlanState = Schema.Struct({
  phase: Schema.String,
  steps: Schema.Array(Schema.Struct({ key: Schema.String, state: Schema.String, condition: Schema.String })),
})

const Started = Schema.Struct({ id: Schema.String, runId: Schema.String })

/** Plan C of the plan's three examples, gated by events and a person instead of project checks so it runs headless. */
const upgradePlan = {
  title: 'Upgrade effect to 4.1.1',
  steps: [
    {
      key: 'pr',
      title: 'Open the PR and wait for CI',
      condition: { _tag: 'Event', name: 'plan.ci', where: [{ path: 'data.conclusion', equals: 'success' }], timeoutHours: 6 },
      loop: {},
    },
    {
      key: 'approve',
      title: 'Approve the upgrade',
      condition: { _tag: 'Approval', by: ['release-owner'], note: 'CI green on the upgrade branch', timeoutHours: 48 },
      loop: {},
    },
    {
      key: 'land',
      title: 'Land it',
      condition: { _tag: 'Event', name: 'plan.land', where: [{ path: 'data.status', equals: 'landed' }], timeoutHours: 2 },
      loop: {},
    },
  ],
}

describe.skip('criterion 14: a plan runs as steps, each gated by its own win condition', () => {
  it.live(
    'starts from the example plan file, which is journaled as the run input, and parks on step 1 of 3 while its condition is unanswered',
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path
        const fs = yield* FileSystem.FileSystem
        const root = yield* repoRoot
        const cli = yield* buildCli
        const where = yield* installation()
        const file = path.join(root, 'examples/plans/dependency-upgrade.json')
        // The example is a document a person copies: it decodes, and its first step is a check the engine must run.
        const plan = yield* json(yield* fs.readFileString(file))
        const thread = (yield* maoOk(cli, where, ['threads', 'new', 'upgrade effect'])).stdout.trim().split('\n')[0] ?? ''
        const started = yield* Schema.decodeUnknownEffect(Started)(
          yield* json((yield* maoOk(cli, where, ['op', 'run', 'plans.start', JSON.stringify({ threadId: thread, plan })])).stdout),
        )
        const state = yield* Schema.decodeUnknownEffect(PlanState)(
          yield* json((yield* maoOk(cli, where, ['op', 'run', 'plans.get', JSON.stringify({ id: started.id })])).stdout),
        )
        assert.strictEqual(state.phase, 'waiting')
        assert.deepStrictEqual(
          state.steps.map(step => step.key),
          ['upgrade', 'pr', 'land'],
        )
        assert.strictEqual(state.steps[0]?.state, 'waiting')
        assert.match(state.steps[0]?.condition ?? '', /checks/u)
        assert.strictEqual(state.steps[1]?.state, 'pending')
      }).pipe(Effect.scoped, Effect.provide(platform)),
    60_000,
  )

  it.live(
    'an event moves the plan off a step, a person approves its own step, and the plan completes at the last condition',
    () =>
      Effect.gen(function* () {
        const cli = yield* buildCli
        const where = yield* installation()
        const thread = (yield* maoOk(cli, where, ['threads', 'new', 'upgrade effect'])).stdout.trim().split('\n')[0] ?? ''
        const started = yield* Schema.decodeUnknownEffect(Started)(
          yield* json((yield* maoOk(cli, where, ['op', 'run', 'plans.start', JSON.stringify({ threadId: thread, plan: upgradePlan })])).stdout),
        )
        const state = () =>
          Effect.flatMap(maoOk(cli, where, ['op', 'run', 'plans.get', JSON.stringify({ id: started.id })]), ran =>
            Effect.flatMap(json(ran.stdout), parsed => Schema.decodeUnknownEffect(PlanState)(parsed)),
          )

        assert.strictEqual((yield* state()).steps[0]?.state, 'waiting')
        yield* maoOk(cli, where, ['op', 'run', 'runs.signal', JSON.stringify({ runId: started.runId, event: 'plan.ci', data: { conclusion: 'success' } })])
        const afterCi = yield* state()
        assert.strictEqual(afterCi.steps[0]?.state, 'done')
        // A person answers the gate, never the agent whose work is reviewed.
        yield* maoOk(cli, where, ['op', 'run', 'plans.approve', JSON.stringify({ id: started.id, key: 'approve', note: 'looks right' })])
        assert.strictEqual((yield* state()).steps[1]?.state, 'done')
        yield* maoOk(cli, where, ['op', 'run', 'runs.signal', JSON.stringify({ runId: started.runId, event: 'plan.land', data: { status: 'landed' } })])
        const complete = yield* state()
        assert.strictEqual(complete.phase, 'complete')
        assert.deepStrictEqual(
          complete.steps.map(step => step.state),
          ['done', 'done', 'done'],
        )
      }).pipe(Effect.scoped, Effect.provide(platform)),
    60_000,
  )

  it.live(
    'a rejection parks the step instead of failing the plan, and the plan can still be cancelled',
    () =>
      Effect.gen(function* () {
        const cli = yield* buildCli
        const where = yield* installation()
        const thread = (yield* maoOk(cli, where, ['threads', 'new', 'upgrade effect'])).stdout.trim().split('\n')[0] ?? ''
        const started = yield* Schema.decodeUnknownEffect(Started)(
          yield* json((yield* maoOk(cli, where, ['op', 'run', 'plans.start', JSON.stringify({ threadId: thread, plan: upgradePlan })])).stdout),
        )
        yield* maoOk(cli, where, ['op', 'run', 'runs.signal', JSON.stringify({ runId: started.runId, event: 'plan.ci', data: { conclusion: 'success' } })])
        yield* maoOk(cli, where, ['op', 'run', 'plans.reject', JSON.stringify({ id: started.id, key: 'approve', reason: 'wrong version' })])
        const parked = yield* Schema.decodeUnknownEffect(PlanState)(
          yield* json((yield* maoOk(cli, where, ['op', 'run', 'plans.get', JSON.stringify({ id: started.id })])).stdout),
        )
        assert.strictEqual(parked.phase, 'waiting')
        assert.strictEqual(parked.steps[1]?.state, 'rejected')
        const cancelled = yield* maoOk(cli, where, ['op', 'run', 'plans.cancel', JSON.stringify({ id: started.id, reason: 'not this week' })])
        assert.match(cancelled.stdout, /cancelled/u)
      }).pipe(Effect.scoped, Effect.provide(platform)),
    60_000,
  )
})

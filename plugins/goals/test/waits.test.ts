import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel, type KernelShape } from '@notrecode/kernel/kernel-service'
import { plansApprove, plansGet } from '@notrecode/plans/contracts'
import { runsSignal } from '@notrecode/runs'
import { threadsCreate } from '@notrecode/threads/contracts'
import { Effect, FileSystem, Ref, type Scope } from 'effect'
import { type DoneCondition, type Goal, goalsCreate, goalsGet } from '../src/index.ts'
import { goalWhere, session, supervise } from './harness.ts'

/**
 * Plan 32 P2: a goal's "done when" may wait on a person (`Approval`) or on something outside (`Event`). The goal pays no
 * round for those: it starts a plan with one step per wait, reads that plan's steps beside its checks, and stops spending
 * while only the waits are left. The plan completing is what completes the goal.
 */

const live = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem | Scope.Scope>) => effect.pipe(Effect.scoped, Effect.provide(NodeServices.layer))

const waiting = (goal: Goal) => goal.verdict?.status === 'unmet' && goal.planId !== undefined

const scenario = (input: {
  readonly doneWhen: ReadonlyArray<DoneCondition>
  readonly answer: (input: { readonly kernel: KernelShape; readonly planId: string; readonly runId: string }) => Effect.Effect<unknown, unknown>
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-goals-home-' })
    const modelCalls = yield* Ref.make(0)

    return yield* session({
      home,
      script: () => {
        Effect.runSync(Ref.update(modelCalls, count => count + 1))
        return { text: ['worked'] }
      },
      use: Effect.gen(function* () {
        const kernel = yield* Kernel
        yield* supervise(kernel)
        const thread = yield* kernel.invoke(threadsCreate, { title: 'waits' })
        const created = yield* kernel.invoke(goalsCreate, {
          threadId: thread.id,
          objective: 'Ship once the release is signed off.',
          doneWhen: [...input.doneWhen],
        })
        const planId = created.planId ?? ''
        assert.notStrictEqual(planId, '', 'a goal with a wait holds the plan that waits')
        const held = yield* goalWhere(kernel, thread.id, waiting)
        const plan = yield* kernel.invoke(plansGet, { id: planId })
        const callsWhileWaiting = yield* Ref.get(modelCalls)
        yield* input.answer({ kernel, planId, runId: plan.plan?.plan.runId ?? '' })
        const done = yield* goalWhere(kernel, thread.id, goal => goal.phase !== 'active')
        const { events } = yield* kernel.invoke(goalsGet, { id: done.id })

        return { held, done, events, callsWhileWaiting, steps: plan.steps.map(step => [step.key, step.condition]) }
      }),
    })
  })

describe('a goal that waits on a person or an event', () => {
  it.live(
    'an approval holds the goal with no round spent, and the person approving completes it',
    () =>
      live(
        Effect.gen(function* () {
          const result = yield* scenario({
            doneWhen: [{ _tag: 'Approval', reason: 'requested-by-user', note: 'Sign off the release.' }],
            answer: input => input.kernel.invoke(plansApprove, { id: input.planId, key: 'when-1' }),
          })
          assert.deepStrictEqual(result.steps, [['when-1', 'approval']])
          assert.include(result.held.verdict?.residual ?? '', 'waits for a person to approve')
          assert.strictEqual(result.callsWhileWaiting, 0, 'a goal whose only open condition is a wait pays no round')
          assert.strictEqual(result.done.phase, 'complete')
          assert.strictEqual(result.done.verdict?.status, 'met')
          assert.include(
            result.events.map(event => event.kind),
            'completed',
          )
        }),
      ),
    60_000,
  )

  it.live(
    'an event delivered to the plan completes the goal',
    () =>
      live(
        Effect.gen(function* () {
          const result = yield* scenario({
            doneWhen: [{ _tag: 'Event', name: 'release.signed' }],
            answer: input => input.kernel.invoke(runsSignal, { event: 'release.signed', runId: input.runId, data: {} }),
          })
          assert.deepStrictEqual(result.steps, [['when-1', 'event']])
          assert.include(result.held.verdict?.residual ?? '', 'waits for event release.signed')
          assert.strictEqual(result.callsWhileWaiting, 0)
          assert.strictEqual(result.done.phase, 'complete')
        }),
      ),
    60_000,
  )
})

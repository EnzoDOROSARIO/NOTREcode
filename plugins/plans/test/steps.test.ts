import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Kernel, type KernelShape } from '@notrecode/kernel/kernel-service'
import type { CheckDefinition } from '@notrecode/project-checks/contracts'
import { threadsCreate } from '@notrecode/threads/contracts'
import { Effect, FileSystem, Path, type Scope } from 'effect'
import { SqlClient } from 'effect/sql'
import { type PlanDefinition, PlanRules, plansGet, plansStart } from '../src/index.ts'
import { alice, session } from './harness.ts'

/**
 * A plan is steps with win conditions: the thread stops at a step until that step's own condition holds, and it never
 * starts the next step on work the previous one never proved. What a condition passes on is proved elsewhere
 * (`step-runner.test.ts` for the engine's decisions, `verification/acceptance/test/14-plan-steps.test.ts` on a real installation);
 * this file proves the one property a plan cannot do without — the order a condition enforces.
 */

/** A scratch directory with the plans database inside it. */
const scratch = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped()

  return { root, home: path.join(root, 'plans.db') }
})

const scenario = (
  title: string,
  body: (kernel: KernelShape) => Effect.Effect<void, unknown, Kernel | SqlClient.SqlClient | Scope.Scope>,
  checks?: ReadonlyArray<CheckDefinition>,
) =>
  it.effect(
    title,
    () =>
      Effect.gen(function* () {
        const { root, home } = yield* scratch
        const use = Effect.gen(function* () {
          const kernel = yield* Kernel
          yield* body(kernel)
        })
        yield* session(checks === undefined ? { home, use } : { home, use, checks: { root, definitions: checks } })
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    20_000,
  )

const threadOf = (kernel: KernelShape, title: string) => kernel.invoke(threadsCreate, { title }).pipe(withInvocation(alice))

describe('a plan is steps with win conditions', () => {
  scenario(
    'holds at a step whose condition fails instead of advancing to the next one',
    kernel =>
      Effect.gen(function* () {
        const thread = yield* threadOf(kernel, 'a fix its check does not prove')
        const plan: PlanDefinition = {
          title: 'Ship the fix the checks prove',
          steps: [
            {
              key: 'fix',
              title: 'Fix the duplicate charge',
              do: 'Fix the duplicate charge and keep the test that caught it.',
              // One round, so a failing check parks the step on its cap instead of spending the default twenty.
              loop: { maxRounds: 1 },
              condition: { _tag: 'Checks', checks: ['red'] },
            },
            {
              key: 'land',
              title: 'Land the fix',
              do: 'Land the branch once the fix is proven by its check.',
              condition: { _tag: 'Checks', checks: ['green'] },
            },
          ],
        }
        const started = yield* kernel.invoke(plansStart, { threadId: thread.id, plan }).pipe(withInvocation(alice))
        assert.strictEqual(started.state, 'waiting', 'a step whose condition does not hold holds the run: it does not advance')

        const read = yield* kernel.invoke(plansGet, { threadId: thread.id }).pipe(withInvocation(alice))
        assert.deepStrictEqual(
          (read.plan?.steps ?? []).map(entry => [entry.key, entry.state, entry.rounds]),
          [
            ['fix', 'waiting', 1],
            ['land', 'pending', 0],
          ],
          'the second step never starts on work the first never proved',
        )
      }),
    [
      { id: 'red', command: 'false' },
      { id: 'green', command: 'true' },
    ],
  )

  it('never makes a person the default win condition of the plan it drafts', () => {
    const drafted = PlanRules.stepsFromTodos({
      title: 'Promote the open todos',
      steps: [
        { content: 'Run the suite and fix what breaks', status: 'in_progress' },
        { content: 'Land it with the receipt', status: 'pending' },
      ],
    })
    assert.isDefined(drafted)
    assert.deepStrictEqual(
      drafted?.steps.map(step => step.condition._tag),
      ['Judge', 'Judge'],
      'a person decides only when a step asks for one: asking by default is the rubber stamp the rule forbids',
    )
  })
})

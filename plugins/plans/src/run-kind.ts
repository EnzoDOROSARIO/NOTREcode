import { activity, runKind } from '@maocode/runs/authoring'
import { Effect, Schema } from 'effect'
import { PlanKeys, PlanRunInput, planRunKind } from './contracts.ts'

/** What the skeleton journals per step: its key and condition tag, so `plans.get` can show which steps were reached. */
const StepJournaled = Schema.Struct({ key: Schema.String, condition: Schema.String })

/**
 * The `plan.run` kind. This body is the skeleton chunk A ships so the plugin compiles and the projection is real: it
 * journals one activity per step, in order, and completes. The engine that follows replaces the body with the ordered
 * loop — rounds, the stall fingerprint, the round cap and its `plan.extend` wait, the conditions (`checks.run`/
 * `checks.done`, the judge through `decide.ask`, a person through `awaitApproval`, an event through `awaitEvent`),
 * `onFail` repair rounds and the step budget.
 *
 * `startOperation: 'plans.start'` is what a plan spends: a caller reaching this installation through a server needs the
 * grant, and a local caller carries none.
 */
export const planRun = () =>
  runKind({
    kind: planRunKind,
    description: 'A plan: ordered steps, each journaled on its own, each step’s condition deciding whether it is done.',
    input: PlanRunInput,
    output: Schema.Struct({ steps: Schema.Array(Schema.String) }),
    startOperation: 'plans.start',
    run: input =>
      Effect.forEach(
        input.definition.steps,
        step => activity(PlanKeys.stepActivityOf(step.key), Effect.succeed({ key: step.key, condition: step.condition._tag }), { output: StepJournaled }),
        { concurrency: 1 },
      ).pipe(Effect.map(journaled => ({ steps: journaled.map(entry => entry.key) }))),
  })

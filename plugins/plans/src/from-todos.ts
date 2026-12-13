import { todosGet } from '@notrecode/agent-plan/contracts'
import { contribute } from '@notrecode/kernel/contribution'
import { CurrentInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { threadsGet } from '@notrecode/threads/contracts'
import { Effect } from 'effect'
import { type Condition, type PlanDefinition, PlansRefused, plansFromTodos, type Step } from './contracts.ts'
import { PlanRules } from './rules.ts'

/**
 * `plans.fromTodos`: the thread's todo list as a plan draft, one step per open todo. `plans.start` promotes the same
 * list in one call (`stepsFrom: 'todos'`) and judges each step against the todo's own words; a draft instead defaults
 * every win condition to the recorded check, because the list an agent wrote is usually work the project's checks
 * already prove, and a caller who wants a judgement edits the draft before starting it.
 */

/**
 * What a promoted todo is checked by: the project's declared checks, recorded as a receipt. `checks` is omitted, which
 * the schema defines as every declared check, so a draft needs no knowledge of which checks this installation has.
 */
const recordedCheck: Condition = { _tag: 'Checks' }

/** The draft of one todo list, or undefined when no todo is still open: nothing to promote. */
const draftFromTodos = (input: {
  readonly title: string
  readonly steps: ReadonlyArray<{ readonly content: string; readonly status: string }>
}): PlanDefinition | undefined => {
  const promoted = PlanRules.stepsFromTodos(input)
  if (promoted === undefined) return undefined
  const [first, ...rest] = promoted.steps
  const withRecordedCheck = (step: Step): Step => ({ ...step, condition: recordedCheck })
  return { ...promoted, steps: [withRecordedCheck(first), ...rest.map(withRecordedCheck)] }
}

const refused = (message: string, hint: string) => new PlansRefused({ message, hint })

/** The contribution `plans.fromTodos` runs as: it reads the thread and its todos through the kernel, so setup only wires it. */
export const planFromTodos = () =>
  contribute(plansFromTodos).impl({
    name: 'from-todos',
    strength: 'default',
    run: input =>
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const invocation = yield* CurrentInvocation
        const threadId = input.threadId ?? invocation.scope.thread
        if (threadId === undefined)
          return yield* refused('plans.fromTodos needs a thread', 'Pass threadId, or call it from an agent turn of the thread whose todos you want.')
        const thread = yield* kernel
          .invoke(threadsGet, { thread: threadId })
          .pipe(Effect.mapError(() => refused(`thread ${threadId} cannot take a plan`, 'Check the thread id with notre threads list.')))
        const plan = yield* kernel
          .invoke(todosGet, { threadId })
          .pipe(
            Effect.mapError(error =>
              refused(
                `the thread’s todos cannot be read: ${error._tag}`,
                'Enable the agent-plan plugin (todos.get), or pass `plan` to plans.start with the steps you want.',
              ),
            ),
          )
        const draft = draftFromTodos({ title: `From todos: ${thread.title}`, steps: plan.steps })
        if (draft === undefined)
          return yield* refused(
            `thread ${threadId} has no open todo to promote`,
            'Write the steps with todos.write first, then draft again; or pass `plan` to plans.start with the steps you want.',
          )

        return draft
      }).pipe(Effect.withSpan('plans from-todos')),
  })

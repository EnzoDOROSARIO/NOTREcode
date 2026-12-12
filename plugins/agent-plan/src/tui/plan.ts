import { type ScreenRow, type ScreenSpec, ScreenSpecs } from '@notrecode/cli-plugin/tui'
import { Schema } from 'effect'
import { TextKit } from '@notrecode/runtime-contracts/text'

/**
 * The Plan screen (TUI parity for the pinned step, VISION 3.24): the open thread's steps, the same read the web chip and
 * `notre todos get` show. One row per step with the glyph of its status, what it does and how long it took, under the plan's
 * own header ("Step 2 of 3", or "3 of 3 done"), and Enter reads every step in full. Read-only: the agent writes the plan
 * with `todos.write`, so nothing here changes it.
 *
 * The screen reads `todos.get`, and the TUI draws a screen only from a successful read: with no thread open the read is
 * asked for a thread id that cannot exist, which the store answers with the empty plan it answers for any thread without
 * one, and the row read back says how to open a thread.
 */

/** The plan's fields this screen reads; `todos.get` answers the whole `PlanView`. */
const Plan = Schema.Struct({
  threadId: Schema.String,
  writes: Schema.Number,
  label: Schema.String,
  total: Schema.Number,
  completed: Schema.Number,
  done: Schema.Boolean,
  steps: Schema.Array(
    Schema.Struct({
      content: Schema.String,
      status: Schema.Literals(['pending', 'in_progress', 'completed']),
      elapsedMs: Schema.NullOr(Schema.Number),
    }),
  ),
})

/** The thread id the screen asks for while no thread is open: a uuid-shaped id cannot collide with it. */
const noThread = 'no-thread'

/** Each status's one glyph, so a monochrome terminal reads where a step stands from the row. */
const marks = { pending: '○', in_progress: '◐', completed: '✓' } as const

/** `12s`, `1m 4s`, `2h 8m`: a step's time, in the units a person reads at a glance. */
const spent = (millis: number): string => {
  const seconds = Math.round(millis / 1_000)
  if (seconds < 60) return `${String(seconds)}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${String(minutes)}m ${String(seconds % 60)}s`
  return `${String(Math.floor(minutes / 60))}h ${String(minutes % 60)}m`
}

/** What one step did, in the words its status says: a pending step has no time yet. */
const did = (step: Schema.Schema.Type<typeof Plan>['steps'][number]): string =>
  step.status === 'pending'
    ? 'not started'
    : step.elapsedMs === null
      ? step.status === 'completed'
        ? 'done'
        : 'running'
      : `${step.status === 'completed' ? 'done in' : 'running'} ${spent(step.elapsedMs)}`

const planOf = (output: Schema.Json) => ScreenSpecs.decode(Plan, output)

/** What every row carries: the thread the plan belongs to, and the 1-based step it names (0 on a row that names none). */
const RowKey = Schema.Struct({ threadId: Schema.String, step: Schema.Number })

const keyOf = (row: ScreenRow) => ScreenSpecs.decode(RowKey, row.data)

/** One row per step, in the plan's order; the plan's own label is the section, so the box header states where it stands. */
const rows = (output: Schema.Json): ReadonlyArray<ScreenRow> => {
  const plan = planOf(output)
  if (plan.threadId === noThread)
    return [
      {
        key: noThread,
        label: 'No thread open',
        detail: 'esc, then shift+tab to the thread list and enter opens one, or send a message to start one; /plan then reads its steps',
        section: plan.label,
        data: { threadId: plan.threadId, step: 0 },
      },
    ]
  if (plan.steps.length === 0)
    return [
      {
        key: 'no-plan',
        label: 'No plan yet',
        detail: 'the agent records one with todos_write, step by step',
        section: plan.label,
        data: { threadId: plan.threadId, step: 0 },
      },
    ]
  return plan.steps.map((step, index) => ({
    key: `${String(index + 1)}`,
    label: `${marks[step.status]} ${step.content}`,
    detail: did(step),
    section: plan.label,
    data: { threadId: plan.threadId, step: index + 1 },
  }))
}

/** Enter reads the plan in full: every step, where it stands and how long it took, with the count behind the timing. */
const planText = (output: Schema.Json): string => {
  const plan = planOf(output)
  const header = `${plan.label} · ${String(plan.completed)} of ${String(plan.total)} done · ${TextKit.plural({ count: plan.writes, one: 'write' })}`
  if (plan.steps.length === 0) return `${header}\nno step yet: todos_write records the whole list each time the agent works one.`
  return [header, ...plan.steps.map((step, index) => `${String(index + 1)}. ${marks[step.status]} ${step.content} · ${did(step)}`)].join('\n')
}

/** The open thread's plan: Enter reads its steps in full; the plan itself is the agent's to write. */
const planScreen: ScreenSpec = {
  id: 'plan',
  title: 'Plan',
  slash: 'plan',
  load: { operation: 'todos.get', input: context => ({ threadId: context.thread ?? noThread }) },
  rows,
  actions: [
    {
      key: 'return',
      label: 'Read',
      operation: 'todos.get',
      input: row => {
        const key = keyOf(row)
        if (key.threadId === noThread) throw new Error('no thread is open: esc, then shift+tab to the thread list and enter opens one')
        if (key.step === 0) throw new Error("there is no step to read yet: the agent writes this thread's plan with todos_write as it works")
        return { threadId: key.threadId }
      },
      confirm: false,
      after: 'result',
      format: planText,
    },
  ],
}

export default planScreen

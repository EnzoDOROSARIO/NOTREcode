import { Goal, goalsPause, goalsResume, goalsWatch } from '@maocode/goals/contracts'
import { Effect, Schema, Stream } from 'effect'
import { Command, Subscription, type Update } from 'foldkit'
import { defineMessageUnion } from 'foldkit/message'
import { defineView } from 'foldkit/submodel'
import { Bundle } from 'foldkit-bundle'
import { Button } from 'foldkit-mixins-ui'
import { classes, truncate } from '../design/common.ts'
import { css } from '../design/css.ts'
import { describeError } from '../errors.ts'
import { icon } from '../icons.ts'
import { KernelClient } from '../kernel-client.ts'
import { makeKeptStreams } from '../kept-streams.ts'
import { ButtonStyles } from '../ui/button.ts'
import { scopedId } from '../id-scope.ts'

const Model = Schema.Struct({
  threadId: Schema.String,
  goal: Schema.NullOr(Goal),
  busy: Schema.Boolean,
  error: Schema.String,
})
type Model = typeof Model.Type

const Message = defineMessageUnion({
  Watched: { goal: Schema.NullOr(Goal) },
  Toggled: {},
  Answered: { goal: Goal },
  Failed: { message: Schema.String },
})
type Message = typeof Message.Type

const Toggle = Command.define('ToggleGoal', {
  args: { id: Schema.String, pause: Schema.Boolean },
  messages: [Message.Answered, Message.Failed],
  execute: ({ id, pause }: { readonly id: string; readonly pause: boolean }) =>
    KernelClient.use(client => (pause ? client.invoke(goalsPause, { id, reason: 'paused from the thread header' }) : client.invoke(goalsResume, { id }))).pipe(
      Effect.map(goal => Message.Answered({ goal })),
      Effect.catch(error => Effect.succeed(Message.Failed({ message: describeError(error) }))),
    ),
})

/** A paused goal resumes; an active one pauses; a goal out of rounds, blocked by the agent or complete has no button. */
const actionOf = (goal: Goal | null): 'pause' | 'resume' | null => {
  if (goal === null) return null
  if (goal.phase === 'active') return 'pause'
  if (goal.phase === 'paused') return 'resume'
  return null
}

const update = (model: Model, message: Message) =>
  Message.match<Update.Return<Model, Message, KernelClient>>(message, {
    Watched: ({ goal }) => ({ model: { ...model, goal, busy: false } }),
    Toggled: () => {
      const action = actionOf(model.goal)
      if (model.goal === null || action === null || model.busy) return { model }
      return { model: { ...model, busy: true, error: '' }, commands: [Toggle({ id: model.goal.id, pause: action === 'pause' })] }
    },
    Answered: ({ goal }) => ({ model: { ...model, goal, busy: false } }),
    Failed: ({ message: error }) => ({ model: { ...model, busy: false, error } }),
  })

/** The thread's goal as it changes (`goals.watch`); a kernel without the goals plugin shows nothing. */
/** This tab's stream outlives the tab collection's Subscription restarts (`kept-streams.ts`, plans/17 WB5). */
const liveStreams = makeKeptStreams<Message>({ grace: '5 seconds' })

const subscriptions = () =>
  Subscription.make<Model, Message, KernelClient>()(entry => ({
    goal: entry(
      { threadId: Schema.String },
      {
        modelToDependencies: model => ({ threadId: model.threadId }),
        dependenciesToStream: ({ threadId }) =>
          threadId === ''
            ? Stream.empty
            : liveStreams.stream(
                `goals:${threadId}`,
                Stream.unwrap(KernelClient.use(client => Effect.succeed(client.stream(goalsWatch, { threadId })))).pipe(
                  Stream.map(event => Message.Watched({ goal: event.goal })),
                  Stream.catch(() => Stream.empty),
                ),
              ),
      },
    ),
  }))

const ActionStyle = ButtonStyles.icon

const styles = {
  chip: css.class({
    display: 'inline-flex',
    flex: 'none',
    alignItems: 'center',
    gap: 0.5,
    maxWidth: '220px',
    height: '30px',
    paddingInline: 1,
    borderRadius: 'full',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    color: 'fg-muted',
    fontSize: 'xs',
    fontVariantNumeric: 'tabular-nums',
    phone: { paddingInline: 0.75 },
    '&[data-phase="active"]': { borderColor: 'accent', color: 'fg' },
    '&[data-phase="paused"]': { borderColor: 'warning', color: 'fg' },
    '&[data-phase="blocked"]': { borderColor: 'danger', color: 'danger-ink' },
  }),
  group: css.class({ display: 'inline-flex', flex: 'none', alignItems: 'center', gap: 0.25 }),
  action: css.class({ width: '30px', minWidth: '30px', height: '30px', minHeight: '30px', padding: 0 }),
  /** The phase word gives way on a phone; the border colour and the title still say it. */
  word: css.class({ phone: { display: 'none' } }),
}

const words = { active: 'Goal', paused: 'Goal paused', blocked: 'Goal blocked', complete: 'Goal done' } satisfies Record<Goal['phase'], string>

const view = defineView<Model, Message>((model, h) => {
  const goal = model.goal
  if (goal === null) return h.span([h.Id(scopedId('goal-chip')), h.Hidden(true)], [])
  const action = actionOf(goal)
  const reason = goal.reason === null ? '' : ` — ${goal.reason.code}: ${goal.reason.message}`
  return h.span(
    [h.Class(styles.group)],
    [
      h.span(
        [
          h.Id(scopedId('goal-chip')),
          h.Class(styles.chip),
          h.DataAttribute('phase', goal.phase),
          h.Title(`${goal.objective}${reason}${model.error === '' ? '' : `\n${model.error}`}`),
        ],
        [h.span([h.Class(classes(truncate, styles.word))], [words[goal.phase]]), h.span([], [`${goal.rounds}/${goal.maxRounds}`])],
      ),
      ...(action === null
        ? []
        : [
            Button.view(
              {
                label: action === 'pause' ? 'Pause goal' : 'Resume goal',
                icon: icon(action === 'pause' ? 'pause' : 'play', h, 'sm'),
                style: ActionStyle,
                onClick: Message.Toggled(),
                attributes: { button: [h.Id(scopedId('goal-action')), h.Class(styles.action), h.Disabled(model.busy), h.Title(`${action} the goal`)] },
              },
              h,
            ),
          ]),
    ],
  )
})

/** The thread header's goal: phase and rounds, the objective and why it stopped on hover, and pause / resume. */
export const GoalChip = Bundle.make('GoalChip', { Model, Message, init: () => ({ model: goalChipInitial('') }), update, subscriptions, view })

export const goalChipInitial = (threadId: string): Model => ({ threadId, goal: null, busy: false, error: '' })

/** Keeps the chip when the thread did not change (a new run on the same thread). */
export const goalChipFor = (model: Model, threadId: string): Model => (model.threadId === threadId ? model : goalChipInitial(threadId))

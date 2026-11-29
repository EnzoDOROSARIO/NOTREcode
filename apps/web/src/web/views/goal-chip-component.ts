import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import type { Goal, GoalPhase } from '@maocode/goals/contracts'
import { Effect, Option, Schema, Stream } from 'effect'
import { classes, srOnly, truncate } from '../design/common.ts'
import { css } from '../design/css.ts'
import { describeError } from '../errors.ts'
import { iconMasks } from '../icons.ts'
import { KernelClient } from '../kernel-client.ts'
import { buttonClasses } from '../ui/button-classes.ts'
import { headerId, ThreadHeaderFacts, threadHeaderChannels } from './thread-header-facts.ts'

/**
 * The thread header's goal as an Effect UI component: phase and rounds, the objective and why it stopped on hover, and
 * pause / resume. It watches the thread's goal (`goals.watch`) and pauses or resumes it (`goals.pause`, `goals.resume`)
 * itself; the thread comes down the tab's header channel (`thread-header-facts.ts`).
 *
 * The fields it draws are decoded here: the goals contract (its phases, its checks and its prose) is weight the page
 * does not need before a goal exists, so it loads with the first `goals.*` call, and `phases` is checked against the
 * contract's own `GoalPhase` at compile time.
 */
const phases = ['active', 'paused', 'blocked', 'complete'] as const satisfies ReadonlyArray<GoalPhase>
const GoalRow = Schema.Struct({
  id: Schema.String,
  objective: Schema.String,
  phase: Schema.Literals(phases),
  rounds: Schema.Int,
  maxRounds: Schema.Int,
  reason: Schema.NullOr(Schema.Struct({ code: Schema.String, message: Schema.String })),
})
export type GoalRow = typeof GoalRow.Type

const contract = () => import('@maocode/goals/contracts')

/** A goal the chip can draw, or null: an absent goal, or a payload these six fields do not describe. */
const rowOf = (goal: Goal | null): GoalRow | null => (goal === null ? null : Option.getOrNull(Schema.decodeUnknownOption(GoalRow)(goal)))

const GoalChipProps = Schema.Struct({
  /** The layout's panel id: the channel the thread panel publishes this tab's header facts on. */
  panel: Schema.String,
})

export const GoalChipMessage = UiSchema.TaggedEnum({
  Received: { facts: ThreadHeaderFacts },
  Watched: { goal: Schema.NullOr(GoalRow) },
  Toggled: {},
  Answered: { goal: GoalRow },
  Failed: { message: Schema.String },
})

const GoalChipModel = Schema.Struct({
  facts: ThreadHeaderFacts,
  goal: Schema.NullOr(GoalRow),
  busy: Schema.Boolean,
  error: Schema.String,
})

/** Pauses an active goal or resumes a paused one, and answers with the goal it became. */
export class ToggleGoal extends Command.Service<ToggleGoal>()('goal-chip/ToggleGoal', {
  args: { id: Schema.String, pause: Schema.Boolean },
  success: GoalChipMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ id, pause }) =>
        Effect.promise(contract).pipe(
          Effect.flatMap(({ goalsPause, goalsResume }) =>
            pause ? client.invoke(goalsPause, { id, reason: 'paused from the thread header' }) : client.invoke(goalsResume, { id }),
          ),
          Effect.map(goal => {
            const row = rowOf(goal)
            return row === null
              ? GoalChipMessage.Failed({ message: 'The goals plugin answered a goal this page cannot draw: run `mao plugins status goals`.' })
              : GoalChipMessage.Answered({ goal: row })
          }),
          Effect.catch(error => Effect.succeed(GoalChipMessage.Failed({ message: describeError(error) }))),
        )
    }),
  )
}

/** A paused goal resumes; an active one pauses; a goal out of rounds, blocked by the agent or complete has no button. */
const actionOf = (goal: GoalRow | null): 'pause' | 'resume' | null => {
  if (goal === null) return null
  if (goal.phase === 'active') return 'pause'
  if (goal.phase === 'paused') return 'resume'
  return null
}

/** The thread's goal as it changes; a kernel without the goals plugin shows nothing. */
const watchGoal = (threadId: string) =>
  Stream.unwrap(
    Effect.promise(contract).pipe(Effect.flatMap(({ goalsWatch }) => KernelClient.use(client => Effect.succeed(client.stream(goalsWatch, { threadId }))))),
  ).pipe(
    Stream.map(event => GoalChipMessage.Watched({ goal: rowOf(event.goal) })),
    Stream.catch(() => Stream.empty),
  )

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

const words = { active: 'Goal', paused: 'Goal paused', blocked: 'Goal blocked', complete: 'Goal done' } satisfies Record<GoalRow['phase'], string>

const GoalChipDef = Html.component({
  name: 'GoalChip',
  props: GoalChipProps,
  model: GoalChipModel,
  message: GoalChipMessage,
})

export const GoalChipNoDeps = GoalChipDef.make({
  init: $ => $.set({ facts: threadHeaderChannels.of($.props.panel).current(), goal: null, busy: false, error: '' }),
  subscriptions: $ => [
    Subscription.make('facts', threadHeaderChannels.of($.props.panel).changes.pipe(Stream.map(facts => GoalChipMessage.Received({ facts })))),
    $.model.facts.threadId === '' ? false : Subscription.make('goal', $.model.facts.threadId, watchGoal),
  ],
  update: {
    // A new run on the same thread keeps the chip; another thread starts from nothing.
    Received: ($, { facts }) => (facts.threadId === $.model.facts.threadId ? $.evolve({ facts }) : $.set({ facts, goal: null, busy: false, error: '' })),
    Watched: ($, { goal }) => $.evolve({ goal, busy: false }),
    Toggled: $ => {
      const goal = $.model.goal
      const action = actionOf(goal)
      if (goal === null || action === null || $.model.busy) return $
      return $.evolve({ busy: true, error: '' }).run(ToggleGoal.make({ id: goal.id, pause: action === 'pause' }))
    },
    Answered: ($, { goal }) => $.evolve({ goal, busy: false }),
    Failed: ($, { message }) => $.evolve({ busy: false, error: message }),
  },
  view: (h, model) => {
    const id = (base: string) => headerId(model.facts, base)
    const goal = model.goal
    if (goal === null) return h.span.attr('id', id('goal-chip')).attr('hidden', '')
    const action = actionOf(goal)
    const reason = goal.reason === null ? '' : ` — ${goal.reason.code}: ${goal.reason.message}`
    const label = action === 'pause' ? 'Pause goal' : 'Resume goal'
    return h.span.class(styles.group).children(
      h.span
        .attr('id', id('goal-chip'))
        .class(styles.chip)
        .attr('data-phase', goal.phase)
        .attr('title', `${goal.objective}${reason}${model.error === '' ? '' : `\n${model.error}`}`)
        .children(h.span.class(classes(truncate, styles.word)).children(words[goal.phase]), h.span.children(`${goal.rounds}/${goal.maxRounds}`)),
      action === null
        ? false
        : Button(h, { props: { type: 'button', disabled: model.busy }, onPress: GoalChipMessage.Toggled() })
            .attr('id', id('goal-action'))
            .attr('title', `${action} the goal`)
            .class(classes(buttonClasses.icon, styles.action))
            .children(h.span.class(action === 'pause' ? iconMasks.pause : iconMasks.play).attr('aria-hidden', 'true'), h.span.class(srOnly).children(label)),
    )
  },
})

/** The goal chip on Effect UI: its Command reads through the page's connection, provided by the island at mount. */
export const GoalChip = GoalChipNoDeps.pipe(Component.provide(ToggleGoal.layer))

import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import type { Goal, GoalPhase } from '@maocode/goals/contracts'
import { askPerson } from '@maocode/web-plugin/ask-person'
import { PageDialog } from '@maocode/web-plugin/dialog'
import { Effect, Layer, Option, Schema, Stream } from 'effect'
import { classes, phoneTargets, srOnly, truncate } from '../design/common.ts'
import { css } from '../design/css.ts'
import { describeError } from '../errors.ts'
import { iconMasks } from '../icons.ts'
import { KernelClient } from '../kernel-client.ts'
import { stackCard, stackIcons } from '@maocode/web-plugin/stack-card'
import { headerId, ThreadHeaderFacts, threadHeaderChannels } from './thread-header-facts.ts'

/**
 * The thread's goal as the Ongoing Goal row of DSH's stack above the composer: the goal mark, the phase, the objective
 * on one line (whole, with why it stopped, on hover) and its rounds, and on the right edit, stop and pause / resume. It
 * watches the thread's goal (`goals.watch`) and changes it itself: the pencil edits the objective in place
 * (`goals.update`), the trash stops the goal once a person confirms in the page dialog (`goals.block`, which a person
 * reverses with resume from the Goals panel), and pause / resume (`goals.pause`, `goals.resume`). The thread comes down
 * the tab's header channel (`thread-header-facts.ts`).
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

/** A goal the row can draw, or null: an absent goal, or a payload these six fields do not describe. */
const rowOf = (goal: Goal | null): GoalRow | null => (goal === null ? null : Option.getOrNull(Schema.decodeUnknownOption(GoalRow)(goal)))

const GoalChipProps = Schema.Struct({
  /** The layout's panel id: the channel the thread panel publishes this tab's header facts on. */
  panel: Schema.String,
})

export const GoalChipMessage = UiSchema.TaggedEnum({
  Received: { facts: ThreadHeaderFacts },
  Watched: { goal: Schema.NullOr(GoalRow) },
  Toggled: {},
  /** The pencil: the objective becomes a field; Enter saves, Escape leaves it as it was. */
  StartedEdit: {},
  Typed: { value: Schema.String },
  Saved: {},
  CancelledEdit: {},
  /** The trash: stop the goal, once the page dialog says yes. */
  PressedStop: {},
  /** The page dialog's no: nothing changed. */
  KeptGoal: {},
  Answered: { goal: GoalRow },
  Failed: { message: Schema.String },
})

const GoalChipModel = Schema.Struct({
  facts: ThreadHeaderFacts,
  goal: Schema.NullOr(GoalRow),
  busy: Schema.Boolean,
  error: Schema.String,
  /** The objective being edited, or null while the row reads. */
  draft: Schema.NullOr(Schema.String),
})

/** The goal a goals operation answered, as the message the row handles next. */
const answered = (goal: Goal) => {
  const row = rowOf(goal)
  return row === null
    ? GoalChipMessage.Failed({ message: 'The goals plugin answered a goal this page cannot draw: run `mao plugins status goals`.' })
    : GoalChipMessage.Answered({ goal: row })
}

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
            pause ? client.invoke(goalsPause, { id, reason: 'paused from the thread' }) : client.invoke(goalsResume, { id }),
          ),
          Effect.map(answered),
          Effect.catch(error => Effect.succeed(GoalChipMessage.Failed({ message: describeError(error) }))),
        )
    }),
  )
}

/** Saves an edited objective (`goals.update`: only a person may edit), and answers with the goal it became. */
export class EditGoal extends Command.Service<EditGoal>()('goal-chip/EditGoal', {
  args: { id: Schema.String, objective: Schema.String },
  success: GoalChipMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ id, objective }) =>
        Effect.promise(contract).pipe(
          Effect.flatMap(({ goalsUpdate }) => client.invoke(goalsUpdate, { id, objective })),
          Effect.map(answered),
          Effect.catch(error => Effect.succeed(GoalChipMessage.Failed({ message: describeError(error) }))),
        )
    }),
  )
}

/**
 * Stops the goal once a person said yes in the page dialog: a person's `goals.block` stops its rounds at once and keeps
 * it, so resume brings it back. A no changes nothing.
 */
export class StopGoal extends Command.Service<StopGoal>()('goal-chip/StopGoal', {
  args: { id: Schema.String, objective: Schema.String },
  success: GoalChipMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const dialogs = yield* PageDialog
      return ({ id, objective }) =>
        askPerson<typeof GoalChipMessage.Type | 'yes'>(dialogs, {
          plugin: 'goals',
          title: 'Stop this goal?',
          body: `${objective}: no more rounds run. Resume it from the Goals panel to continue.`,
          confirmLabel: 'Stop goal',
          tone: 'danger',
          yes: 'yes',
          no: GoalChipMessage.KeptGoal(),
          busy: message => GoalChipMessage.Failed({ message }),
        }).pipe(
          Effect.flatMap(answer =>
            answer === 'yes'
              ? Effect.promise(contract).pipe(
                  Effect.flatMap(({ goalsBlock }) => client.invoke(goalsBlock, { id, reason: 'Stopped by the person from the thread.' })),
                  Effect.map(outcome => answered(outcome.goal)),
                  Effect.catch(error => Effect.succeed(GoalChipMessage.Failed({ message: describeError(error) }))),
                )
              : Effect.succeed(answer),
          ),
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
  row: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    minHeight: '36px',
    marginInline: 1,
    paddingLeft: 1.5,
    paddingRight: 0.5,
    color: 'fg-muted',
    fontSize: 'sm',
    fontVariantNumeric: 'tabular-nums',
    boxShadow: 'raised',
    phone: { marginInline: 0, minHeight: '44px', paddingLeft: 1, gap: 0.75 },
    '&[data-phase="paused"]': { borderColor: 'warning' },
    '&[data-phase="blocked"]': { borderColor: 'danger' },
  }),
  mark: css.class({ color: 'fg-subtle', '[data-phase="active"] &': { color: 'accent' } }),
  word: css.class({ flex: 'none', color: 'fg', fontWeight: 'semibold', '[data-phase="blocked"] &': { color: 'danger-ink' } }),
  objective: css.class({ minWidth: 0, flex: 1, color: 'fg-muted' }),
  rounds: css.class({ flex: 'none', color: 'fg-subtle', fontSize: 'xs' }),
  field: css.class({
    minWidth: 0,
    flex: 1,
    minHeight: '28px',
    paddingInline: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
    borderRadius: 'sm',
    backgroundColor: 'bg',
    color: 'fg',
    font: 'inherit',
    fontSize: 'sm',
  }),
  actions: css.class({ display: 'flex', flex: 'none', alignItems: 'center', gap: 0.25 }),
  action: css.class({
    display: 'inline-flex',
    flex: 'none',
    alignItems: 'center',
    justifyContent: 'center',
    width: '28px',
    height: '28px',
    padding: 0,
    border: 0,
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg-subtle',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    _disabled: { opacity: 0.4, cursor: 'default' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus' },
  }),
}

const words = { active: 'Ongoing Goal', paused: 'Goal paused', blocked: 'Goal blocked', complete: 'Goal done' } satisfies Record<GoalRow['phase'], string>

const GoalChipDef = Html.component({
  name: 'GoalChip',
  props: GoalChipProps,
  model: GoalChipModel,
  message: GoalChipMessage,
})

export const GoalChipNoDeps = GoalChipDef.make({
  init: $ => $.set({ facts: threadHeaderChannels.of($.props.panel).current(), goal: null, busy: false, error: '', draft: null }),
  subscriptions: $ => [
    Subscription.make('facts', threadHeaderChannels.of($.props.panel).changes.pipe(Stream.map(facts => GoalChipMessage.Received({ facts })))),
    $.model.facts.threadId === '' ? false : Subscription.make('goal', $.model.facts.threadId, watchGoal),
  ],
  update: {
    // A new run on the same thread keeps the row; another thread starts from nothing.
    Received: ($, { facts }) =>
      facts.threadId === $.model.facts.threadId ? $.evolve({ facts }) : $.set({ facts, goal: null, busy: false, error: '', draft: null }),
    Watched: ($, { goal }) => $.evolve({ goal, busy: false }),
    Toggled: $ => {
      const goal = $.model.goal
      const action = actionOf(goal)
      if (goal === null || action === null || $.model.busy) return $
      return $.evolve({ busy: true, error: '' }).run(ToggleGoal.make({ id: goal.id, pause: action === 'pause' }))
    },
    StartedEdit: $ => ($.model.goal === null || $.model.busy ? $ : $.evolve({ draft: $.model.goal.objective, error: '' })),
    Typed: ($, { value }) => ($.model.draft === null ? $ : $.evolve({ draft: value })),
    Saved: $ => {
      const goal = $.model.goal
      const objective = $.model.draft?.trim() ?? ''
      if (goal === null || $.model.busy) return $
      if (objective === '' || objective === goal.objective) return $.evolve({ draft: null })
      return $.evolve({ busy: true, error: '' }).run(EditGoal.make({ id: goal.id, objective }))
    },
    CancelledEdit: $ => $.evolve({ draft: null }),
    PressedStop: $ => {
      const goal = $.model.goal
      if (goal === null || $.model.busy) return $
      return $.evolve({ busy: true, error: '' }).run(StopGoal.make({ id: goal.id, objective: goal.objective }))
    },
    KeptGoal: $ => $.evolve({ busy: false }),
    Answered: ($, { goal }) => $.evolve({ goal, busy: false, draft: null }),
    Failed: ($, { message }) => $.evolve({ busy: false, error: message }),
  },
  view: (h, model) => {
    const id = (base: string) => headerId(model.facts, base)
    const goal = model.goal
    if (goal === null) return h.span.attr('id', id('goal-chip')).attr('hidden', '')
    const action = actionOf(goal)
    const reason = goal.reason === null ? '' : ` — ${goal.reason.code}: ${goal.reason.message}`
    const open = goal.phase !== 'complete'
    const button = (options: { readonly part: string; readonly label: string; readonly icon: string; readonly message: typeof GoalChipMessage.Type }) =>
      h.button
        .attr('type', 'button')
        .class(styles.action)
        .attr('data-goal-action', options.part)
        .attr('aria-label', options.label)
        .attr('data-tip', options.label)
        .attr('disabled', model.busy ? '' : undefined)
        .on('click', options.message)
        .children(h.span.class(options.icon).attr('aria-hidden', 'true'))
    const label = action === 'pause' ? 'Pause goal' : 'Resume goal'
    return h.div
      .attr('id', id('goal-chip'))
      .class(classes(stackCard, styles.row))
      .attr('data-part', 'goal')
      .attr('data-phase', goal.phase)
      .attr('data-tip', `${goal.objective}${reason}${model.error === '' ? '' : `\n${model.error}`}`)
      .children(
        h.span.class(classes(stackIcons.goal, styles.mark)).attr('aria-hidden', 'true'),
        h.span.class(styles.word).children(words[goal.phase]),
        model.draft === null
          ? h.span.class(classes(styles.objective, truncate)).attr('data-part', 'goal-objective').children(goal.objective)
          : h.input
              .attr('id', id('goal-objective'))
              .class(styles.field)
              .attr('aria-label', 'Goal objective')
              .attr('autofocus', '')
              .value(model.draft)
              .on('input', ({ value }) => GoalChipMessage.Typed({ value }))
              .on(
                'keydown',
                ({ key, composing }) => {
                  if (composing) return undefined
                  if (key === 'Enter') return GoalChipMessage.Saved()
                  if (key === 'Escape') return GoalChipMessage.CancelledEdit()
                  return undefined
                },
                { preventDefault: true },
              ),
        h.span.class(styles.rounds).children(`${goal.rounds}/${goal.maxRounds}`),
        h.span.class(classes(styles.actions, phoneTargets)).children(
          !open
            ? null
            : model.draft === null
              ? button({ part: 'edit', label: 'Edit the objective', icon: iconMasks.pencil, message: GoalChipMessage.StartedEdit() })
              : button({ part: 'save', label: 'Save the objective', icon: iconMasks.check, message: GoalChipMessage.Saved() }),
          !open || goal.phase === 'blocked'
            ? null
            : button({ part: 'stop', label: 'Stop the goal', icon: stackIcons.trash, message: GoalChipMessage.PressedStop() }),
          action === null
            ? null
            : h.button
                .attr('type', 'button')
                .attr('id', id('goal-action'))
                .class(styles.action)
                .attr('data-tip', `${action} the goal`)
                .attr('disabled', model.busy ? '' : undefined)
                .on('click', GoalChipMessage.Toggled())
                .children(
                  h.span.class(action === 'pause' ? iconMasks.pause : iconMasks.play).attr('aria-hidden', 'true'),
                  h.span.class(srOnly).children(label),
                ),
        ),
      )
  },
})

/** The goal row on Effect UI: its Commands read through the page's connection and ask through its dialog, provided at mount. */
export const GoalChip = GoalChipNoDeps.pipe(Component.provide([ToggleGoal.layer, EditGoal.layer, StopGoal.layer.pipe(Layer.provide(PageDialog.layer))]))

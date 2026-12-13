import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { css } from '@notrecode/design/css'
import { IslandEvents, type IslandModule } from '@notrecode/web-plugin'
import { buttonClasses } from '@notrecode/web-plugin/button-classes'
import { KernelClient } from '@notrecode/web-plugin/client'
import { classes, inlineError, phoneTargets, settingsNote } from '@notrecode/web-plugin/design'
import { panelClasses, panelIcons, PanelParts } from '@notrecode/web-plugin/panel'
import { describeError } from '@notrecode/web-plugin/errors'
import { SelectField } from '@notrecode/web-plugin/select-field'
import { threadsList } from '@notrecode/threads/contracts'
import { Effect, Schema, Stream } from 'effect'
import { Goal, GoalEvent, goalsCreate, goalsGet, goalsList, goalsWatch } from '../contracts.ts'

/**
 * The Goals panel (`plans/work/plugin-ui.md` §7, row `goals`): every goal this installation records, newest first, with
 * its phase and how far it got; Enter (or a click) opens one and reads its history with `goals.get`, and the open one
 * follows `goals.watch` while it is drawn. It writes in one place only: an empty panel offers New goal, which picks a thread (`threads.list`) and runs `goals.create`. Complete, pause, resume and extend stay where they are
 * (`notre goals …`, the thread header's chip, the agent's tools), so a panel cannot stop a goal by accident.
 *
 * An Effect UI island (`effect-ui/island.ts`): it reads through the page's connection, and the shell gives it a palette
 * row and a panel kind (`ui-metadata.ts`, loaded only when the panel is first opened).
 */

/** The goals one read returns: `goals.list`'s own default window is what a panel can show without scrolling for a day. */
const listLimit = 50

/** The threads New goal offers: the most recently updated ones, which is where a person means to start a goal. */
const threadWindow = 20

/** One thread the form can start a goal on: its id for `goals.create`, its title for the person. */
const ThreadChoice = Schema.Struct({ id: Schema.String, title: Schema.String })

export const GoalsMessage = UiSchema.TaggedEnum({
  Loaded: { rows: Schema.Array(Goal) },
  Opened: { goal: Goal, events: Schema.Array(GoalEvent) },
  ClickedOpen: { id: Schema.String },
  Closed: {},
  Watched: { goal: Schema.NullOr(Goal) },
  Failed: { message: Schema.String },
  ClickedNew: {},
  ThreadsLoaded: { threads: Schema.Array(ThreadChoice) },
  PickedThread: { id: Schema.String },
  TypedObjective: { value: Schema.String },
  ClickedCreate: {},
  Created: { goal: Goal },
  /** A threads read or a goals.create that failed: the whole sentence the form shows, with its next step. */
  CreateRefused: { message: Schema.String },
  Cancelled: {},
})

/** The goals `goals.list` returns, newest first. */
export class LoadGoals extends Command.Service<LoadGoals>()('goals-island/LoadGoals', {
  args: {},
  success: GoalsMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return () =>
        client.invoke(goalsList, { limit: listLimit }).pipe(
          Effect.match({
            onSuccess: rows => GoalsMessage.Loaded({ rows }),
            onFailure: error => GoalsMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** `goals.get`: one goal with its recent history, by the id `goals.list` printed. */
export class OpenGoal extends Command.Service<OpenGoal>()('goals-island/OpenGoal', {
  args: { id: Schema.String },
  success: GoalsMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ id }: { readonly id: string }) =>
        client.invoke(goalsGet, { id }).pipe(
          Effect.match({
            onSuccess: answer =>
              answer.goal === null
                ? GoalsMessage.Failed({ message: `no goal ${id} any more` })
                : GoalsMessage.Opened({ goal: answer.goal, events: answer.events }),
            onFailure: error => GoalsMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** The threads New goal offers, newest first (`threads.list`); the form starts on the first. */
export class LoadThreads extends Command.Service<LoadThreads>()('goals-island/LoadThreads', {
  args: {},
  success: GoalsMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return () =>
        client.invoke(threadsList, { limit: threadWindow }).pipe(
          Effect.match({
            onSuccess: page => GoalsMessage.ThreadsLoaded({ threads: page.threads.map(thread => ({ id: thread.id, title: thread.title })) }),
            onFailure: error => GoalsMessage.CreateRefused({ message: `Could not read the threads: ${describeError(error)}` }),
          }),
        )
    }),
  )
}

/** `goals.create` on the picked thread: a person creating it starts the first round at once. */
export class CreateGoal extends Command.Service<CreateGoal>()('goals-island/CreateGoal', {
  args: { objective: Schema.String, threadId: Schema.String },
  success: GoalsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ objective, threadId }: { readonly objective: string; readonly threadId: string }) =>
        client.invoke(goalsCreate, { threadId, objective }).pipe(
          Effect.match({
            onSuccess: goal => GoalsMessage.Created({ goal }),
            onFailure: error => GoalsMessage.CreateRefused({ message: `Could not create the goal: ${describeError(error)}` }),
          }),
        )
    }),
  )
}

const styles = {
  /** The list item is a frame only: the button inside carries the row's padding, hover and separator. */
  item: css.class({ display: 'block' }),
  /** A row is the whole pressable line: a native button, so Enter and Space open the goal as they do anywhere. */
  row: css.class({
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'stretch',
    gap: 0.5,
    width: '100%',
    paddingBlock: 1.25,
    paddingInline: 1.75,
    borderWidth: 0,
    backgroundColor: 'transparent',
    color: 'fg',
    fontFamily: 'sans',
    fontSize: 'sm',
    textAlign: 'left',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover' },
    '&[data-open="true"]': { backgroundColor: 'bg-hover' },
    '& + &': { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' },
  }),
  objective: css.class({ fontWeight: 'medium', overflowWrap: 'anywhere' }),
  facts: css.class({ color: 'fg-muted', fontSize: 'xs', fontVariantNumeric: 'tabular-nums' }),
  detail: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1.5,
    paddingBlock: 1.25,
    paddingInline: 1.75,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
  }),
  evidence: css.class({ margin: 0, color: 'fg', fontSize: 'sm', overflowWrap: 'anywhere' }),
  history: css.class({ margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 0.5, listStyle: 'none' }),
  event: css.class({ color: 'fg-muted', fontSize: 'xs', overflowWrap: 'anywhere' }),
  actions: css.class({ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center' }),
  form: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1.5,
    minWidth: 0,
    paddingBlock: 1.25,
    paddingInline: 1.75,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
  }),
  field: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, minWidth: 0, fontSize: 'sm', color: 'fg-muted' }),
}

const GoalsModel = Schema.Struct({
  rows: Schema.Array(Goal),
  /** The goal whose history is open (`goals.get`); `''` when none is. */
  openId: Schema.String,
  /** The open goal and its recent history, as `goals.get` answered; null while nothing is open. */
  detail: Schema.NullOr(Schema.Struct({ goal: Goal, events: Schema.Array(GoalEvent) })),
  error: Schema.String,
  /** Whether the New goal form is open: the empty state's one action. */
  composing: Schema.Boolean,
  /** The threads the form offers, as `threads.list` answered; empty until it has. */
  threads: Schema.Array(ThreadChoice),
  threadsLoaded: Schema.Boolean,
  /** The thread the goal starts on: the newest one until a person picks another; `''` while there is none. */
  threadId: Schema.String,
  objective: Schema.String,
  /** Whether `goals.create` is in flight: Create goal waits, so one press makes one goal. */
  busy: Schema.Boolean,
  /** Why the threads read or `goals.create` failed, with the next step; `''` when nothing did. */
  formError: Schema.String,
})

type GoalsModel = typeof GoalsModel.Type

const GoalsDef = Html.component({ name: 'Goals', model: GoalsModel, message: GoalsMessage, events: IslandEvents })

/** `2026-11-29 14:15` in UTC: when the goal last changed, the same in every reader's browser. */
const moment = (at: number): string => new Date(at).toISOString().slice(0, 16).replace('T', ' ')

/**
 * What the row says under its objective: the phase, why it stopped (a stall, a budget, a round limit, a report, a
 * person), how far it got, and when it last moved — so the stalled goal says `stalled` in the list, not only in a log.
 */
const facts = (goal: Goal): string => {
  const parts: Array<string> = [goal.phase]
  if (goal.reason !== null) parts.push(`${goal.reason.code}: ${goal.reason.message}`)
  parts.push(`round ${goal.rounds}/${goal.maxRounds}`)
  if (goal.idleRounds > 0) parts.push(`${goal.idleRounds} idle round(s)`)
  parts.push(`last progress ${moment(goal.updatedAt)}`)
  return parts.join(' · ')
}

/** The open goal: its objective, the same facts, the evidence it completed with, and its recent history. */
const detailView = GoalsDef.fragment((h, detail: NonNullable<GoalsModel['detail']>) =>
  h.div
    .attr('data-goal-detail', detail.goal.id)
    .class(styles.detail)
    .children(
      h.p.class(classes(styles.objective)).children(detail.goal.objective),
      h.p.attr('data-goal-facts', detail.goal.id).class(settingsNote).children(facts(detail.goal)),
      detail.goal.evidence === null ? [] : h.p.class(styles.evidence).children(`Evidence: ${detail.goal.evidence}`),
      h.ul
        .attr('data-goal-history', detail.goal.id)
        .class(styles.history)
        .children(
          ...detail.events.map(event =>
            h.li
              .key(String(event.seq))
              .class(styles.event)
              .children(`${moment(event.at)} · ${event.kind} · ${event.by} · ${event.detail}`),
          ),
        ),
      h.div.children(
        Button(h, { props: { type: 'button' }, onPress: GoalsMessage.Closed() })
          .attr('data-action', 'close-goal')
          .class(buttonClasses.secondarySm)
          .children('Close'),
      ),
    ),
)

/** One goal: pressing the row (or Enter on it) reads that goal with `goals.get`. */
const rowView = GoalsDef.fragment((h, model: GoalsModel, goal: Goal) =>
  h.li
    .key(goal.id)
    .attr('data-goal', goal.id)
    .class(styles.item)
    .children(
      Button(h, { props: { type: 'button' }, onPress: GoalsMessage.ClickedOpen({ id: goal.id }) })
        .attr('data-goal-open', goal.id)
        .attr('data-open', String(model.openId === goal.id))
        .class(styles.row)
        // A native button's Enter is the browser's; the island handles it too so a keyboard opens the goal in every host.
        .on('keydown', ({ key }) => (key === 'Enter' ? GoalsMessage.ClickedOpen({ id: goal.id }) : undefined))
        .children(
          h.span.class(styles.objective).children(goal.objective),
          h.span.attr('data-goal-phase', goal.phase).class(styles.facts).children(facts(goal)),
        ),
    ),
)

/** New goal: a thread and an objective, and the one action that runs `goals.create` with them. */
const goalForm = GoalsDef.fragment((h, model: GoalsModel) =>
  h.div
    .attr('data-goal-form', '')
    .class(styles.form)
    .children(
      h.label.class(styles.field).children(
        'Thread',
        SelectField(h, {
          key: 'thread',
          props: {
            id: 'goal-thread',
            label: 'Thread',
            value: model.threadId,
            disabled: !model.threadsLoaded || model.threads.length === 0,
            wide: true,
            options: model.threadsLoaded
              ? model.threads.map(thread => ({ value: thread.id, label: thread.title === '' ? thread.id : thread.title }))
              : [{ value: '', label: 'Loading threads…' }],
          },
          onEmit: ({ value }) => GoalsMessage.PickedThread({ id: value }),
        }),
      ),
      model.threadsLoaded && model.threads.length === 0
        ? h.p.attr('id', 'goals-no-thread').class(settingsNote).children('No thread to start a goal on yet. Start a thread, then press New goal again.')
        : [],
      h.label.class(styles.field).children(
        'Objective',
        h.textarea
          .attr('id', 'goal-objective')
          .attr('aria-label', 'Objective')
          .attr('rows', '3')
          .attr('maxlength', '4000')
          .value(model.objective)
          .on('input', ({ value }) => GoalsMessage.TypedObjective({ value })),
      ),
      model.formError === '' ? [] : h.p.attr('id', 'goals-form-error').attr('role', 'alert').class(inlineError).children(model.formError),
      h.div.class(styles.actions).children(
        // Native buttons: their disabled state follows the form, and a press always reaches the island.
        h.button
          .attr('type', 'button')
          .attr('data-command', goalsCreate.id)
          .class(buttonClasses.primarySm)
          .disabled(model.busy || model.objective.trim() === '' || model.threadId === '')
          .on('click', () => GoalsMessage.ClickedCreate())
          .children(model.busy ? 'Creating…' : 'Create goal'),
        h.button
          .attr('type', 'button')
          .attr('data-action', 'cancel-goal')
          .class(buttonClasses.secondarySm)
          .disabled(model.busy)
          .on('click', () => GoalsMessage.Cancelled())
          .children('Cancel'),
      ),
    ),
)

/** No goal recorded: one sentence, the action that starts one, and the same thing as a command for a terminal. */
const emptyView = GoalsDef.fragment((h, model: GoalsModel) =>
  h.div
    .attr('id', 'goals-empty')
    .class(panelClasses.empty)
    .children(
      h.span.attr('aria-hidden', 'true').class(panelClasses.emptyIcon).children(h.span.class(panelIcons.check)),
      h.p.class(panelClasses.emptyTitle).children('No goal yet.'),
      model.composing
        ? goalForm(h, model)
        : h.div.class(styles.actions).children(
            h.button
              .attr('type', 'button')
              .attr('data-action', 'new-goal')
              .class(buttonClasses.primarySm)
              .on('click', () => GoalsMessage.ClickedNew())
              .children('New goal'),
          ),
      h.p.class(panelClasses.emptyText).children(h.code.class(panelClasses.code).children('notre goals create <thread> --objective "…"')),
    ),
)

export const GoalsNoDeps = GoalsDef.make({
  init: $ =>
    $.set({
      rows: [],
      openId: '',
      detail: null,
      error: '',
      composing: false,
      threads: [],
      threadsLoaded: false,
      threadId: '',
      objective: '',
      busy: false,
      formError: '',
    }).run(LoadGoals.make()),
  update: {
    Loaded: ($, { rows }) => $.evolve({ rows, error: '' }),
    Opened: ($, { goal, events }) => $.evolve({ openId: goal.id, detail: { goal, events }, error: '' }),
    ClickedOpen: ($, { id }) => $.evolve({ openId: id, error: '' }).run(OpenGoal.make({ id })),
    Closed: $ => $.evolve({ openId: '', detail: null, error: '' }),
    // The watch carries the thread's newest goal: a different goal than the one open leaves this panel alone.
    Watched: ($, { goal }) => {
      if (goal === null || goal.id !== $.model.openId) return $.evolve({})
      const detail = $.model.detail === null ? null : { ...$.model.detail, goal }
      const rows = $.model.rows.map(row => (row.id === goal.id ? goal : row))
      return $.evolve({ rows, detail })
    },
    // A read that failed leaves no open goal behind: the alert says why, and reopening reads it again.
    Failed: ($, { message }) => $.evolve({ openId: '', detail: null, error: message }),
    ClickedNew: $ => $.evolve({ composing: true, threads: [], threadsLoaded: false, threadId: '', formError: '' }).run(LoadThreads.make()),
    // The newest thread is the default; a pick a person already made survives a later answer that still holds it.
    ThreadsLoaded: ($, { threads }) =>
      $.evolve({
        threads,
        threadsLoaded: true,
        threadId: threads.some(thread => thread.id === $.model.threadId) ? $.model.threadId : (threads[0]?.id ?? ''),
      }),
    PickedThread: ($, { id }) => $.evolve({ threadId: id }),
    TypedObjective: ($, { value }) => $.evolve({ objective: value }),
    ClickedCreate: $ =>
      $.model.busy || $.model.objective.trim() === '' || $.model.threadId === ''
        ? $
        : $.evolve({ busy: true, formError: '' }).run(CreateGoal.make({ objective: $.model.objective.trim(), threadId: $.model.threadId })),
    // The goal it started is the list's newest row: no second read, and the empty state goes with the form.
    Created: ($, { goal }) => $.evolve({ rows: [goal, ...$.model.rows], composing: false, objective: '', busy: false, formError: '' }),
    // A refusal keeps the thread and the objective, so the person fixes what the sentence names and presses again.
    CreateRefused: ($, { message }) => $.evolve({ busy: false, formError: message }),
    Cancelled: $ => $.evolve({ composing: false, objective: '', busy: false, formError: '' }),
  },
  subscriptions: ({ model }) => [
    // The open goal follows `goals.watch` of its own thread: rounds, a pause, a block and the evidence arrive live.
    model.detail === null
      ? false
      : Subscription.make('goal', model.detail.goal.threadId, threadId =>
          Stream.unwrap(KernelClient.use(client => Effect.succeed(client.stream(goalsWatch, { threadId })))).pipe(
            Stream.map(event => GoalsMessage.Watched({ goal: event.goal })),
            Stream.catchCause(() => Stream.make(GoalsMessage.Failed({ message: 'goals.watch stopped: reopen the goal to read it again.' }))),
          ),
        ),
  ],
  view: (h, model) =>
    h.section
      .attr('id', 'goals-panel')
      .attr('data-panel-page', '')
      .attr('aria-busy', String(model.busy))
      .class(classes(panelClasses.pageLane, phoneTargets))
      .children(
        PanelParts.header(h, {
          title: 'Goals',
          count: model.error === '' && model.rows.length > 0 ? model.rows.length : undefined,
          subtitle: 'Long-running objectives a thread keeps working on until they are met.',
          actions:
            model.rows.length === 0 || model.composing
              ? []
              : [
                  h.button
                    .attr('type', 'button')
                    .attr('data-action', 'new-goal')
                    .class(buttonClasses.primarySm)
                    .on('click', () => GoalsMessage.ClickedNew())
                    .children('New goal'),
                ],
        }),
        model.error === '' ? h.p.attr('id', 'goals-error') : PanelParts.error(h, { message: model.error, id: 'goals-error' }),
        model.rows.length === 0
          ? // A failed read knows nothing about the list: the alert says why, and no empty state claims there is none.
            model.error === ''
            ? emptyView(h, model)
            : []
          : h.ul
              .attr('id', 'goals-list')
              .class(panelClasses.list)
              .children(...model.rows.map(goal => rowView(h, model, goal))),
        model.detail === null ? [] : detailView(h, model.detail),
      ),
})

/** What the panel tells the shell: the one upward event an island has (`effect-ui/island.ts`). */
export const GoalsEvents = IslandEvents

/** Goals on Effect UI: its two reads go through the page's connection. */
export const Goals = GoalsNoDeps.pipe(Component.provide([LoadGoals.layer, OpenGoal.layer, LoadThreads.layer, CreateGoal.layer]))

export default { component: Goals, events: GoalsEvents } satisfies IslandModule

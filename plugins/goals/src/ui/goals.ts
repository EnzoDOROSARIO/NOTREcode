import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { css } from '@maocode/design/css'
import { IslandEvents, type IslandModule } from '@maocode/web-plugin'
import { buttonClasses } from '@maocode/web-plugin/button-classes'
import { KernelClient } from '@maocode/web-plugin/client'
import { classes, inlineError, settingsNote, settingsPanel } from '@maocode/web-plugin/design'
import { describeError } from '@maocode/web-plugin/errors'
import { Effect, Schema, Stream } from 'effect'
import { Goal, GoalEvent, goalsGet, goalsList, goalsWatch } from '../contracts.ts'

/**
 * The Goals panel (`plans/work/plugin-ui.md` §7, row `goals`): every goal this installation records, newest first, with
 * its phase and how far it got; Enter (or a click) opens one and reads its history with `goals.get`, and the open one
 * follows `goals.watch` while it is drawn. Read-only on purpose: complete, pause, resume and extend stay where they are
 * (`mao goals …`, the thread header's chip, the agent's tools), so a panel cannot stop a goal by accident.
 *
 * An Effect UI island (`effect-ui/island.ts`): it reads through the page's connection, and the shell gives it a palette
 * row and a panel kind (`ui-metadata.ts`, loaded only when the panel is first opened).
 */

/** The goals one read returns: `goals.list`'s own default window is what a panel can show without scrolling for a day. */
const listLimit = 50

export const GoalsMessage = UiSchema.TaggedEnum({
  Loaded: { rows: Schema.Array(Goal) },
  Opened: { goal: Goal, events: Schema.Array(GoalEvent) },
  ClickedOpen: { id: Schema.String },
  Closed: {},
  Watched: { goal: Schema.NullOr(Goal) },
  Failed: { message: Schema.String },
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

const styles = {
  list: css.class({ margin: 0, padding: 0, borderWidth: '1px', borderStyle: 'solid', borderColor: 'border', borderRadius: 'lg', listStyle: 'none' }),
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
}

const GoalsModel = Schema.Struct({
  rows: Schema.Array(Goal),
  /** The goal whose history is open (`goals.get`); `''` when none is. */
  openId: Schema.String,
  /** The open goal and its recent history, as `goals.get` answered; null while nothing is open. */
  detail: Schema.NullOr(Schema.Struct({ goal: Goal, events: Schema.Array(GoalEvent) })),
  error: Schema.String,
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

export const GoalsNoDeps = GoalsDef.make({
  init: $ => $.set({ rows: [], openId: '', detail: null, error: '' }).run(LoadGoals.make()),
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
      .class(settingsPanel)
      .children(
        model.error === '' ? h.p.attr('id', 'goals-error') : h.p.attr('id', 'goals-error').attr('role', 'alert').class(inlineError).children(model.error),
        model.rows.length === 0
          ? // A failed read knows nothing about the list: the alert says why, and no empty state claims there is none.
            model.error === ''
            ? h.p
                .attr('id', 'goals-empty')
                .class(settingsNote)
                .children('No goal yet: `mao goals create --objective "…"` starts one, or ask the agent for a long-running objective.')
            : []
          : h.ul
              .attr('id', 'goals-list')
              .class(styles.list)
              .children(...model.rows.map(goal => rowView(h, model, goal))),
        model.detail === null ? [] : detailView(h, model.detail),
      ),
})

/** What the panel tells the shell: the one upward event an island has (`effect-ui/island.ts`). */
export const GoalsEvents = IslandEvents

/** Goals on Effect UI: its two reads go through the page's connection. */
export const Goals = GoalsNoDeps.pipe(Component.provide([LoadGoals.layer, OpenGoal.layer]))

export default { component: Goals, events: GoalsEvents } satisfies IslandModule

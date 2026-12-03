import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { css } from '@maocode/design/css'
import { IslandEvents, IslandParams, type IslandModule } from '@maocode/web-plugin'
import { buttonClasses } from '@maocode/web-plugin/button-classes'
import { KernelClient } from '@maocode/web-plugin/client'
import { panelClasses, panelIcons, PanelParts } from '@maocode/web-plugin/panel'
import { describeError } from '@maocode/web-plugin/errors'
import { runsWatch } from '@maocode/runs'
import { messagesWatch } from '@maocode/threads/contracts'
import { Effect, Layer, Result, Schema, Stream } from 'effect'
import { askPerson } from '@maocode/web-plugin/ask-person'
import { PageDialog } from '@maocode/web-plugin/dialog'
import { agentChildren, ChildStatus } from '../contracts.ts'

/**
 * The Subagents panel: the children one coordinator thread delegated to (`agent.children`), each with its task, the
 * agent that ran it, its run state, whether it reported back and the first line of its latest result. Open shows the
 * child's thread through the island's one upward event (`IslandEvents.OpenPanel`) and starts nothing; Stop interrupts
 * the child's run (`agent.interrupt`) behind a confirm, because stopping a subagent is a person's decision.
 *
 * An Effect UI island (`effect-ui/island.ts`): it reads and writes through the page's own connection, and the shell
 * gives it a panel kind from the plugin's own `ui-metadata.ts` (`contributeUi`), never a line in `apps/web`. The thread
 * is the panel's `threadId` param (`IslandParams`), so two panels of two coordinators stay apart.
 *
 * Live without a timer: while the panel is drawn it follows each running child's run (`runs.watch`) and the
 * coordinator's thread (`messages.watch`), and re-reads `agent.children` on what arrives. A child that settles and
 * reports therefore moves its row to `reported` in place, which is what the coordinator is woken for
 * (`plugins/delegation/src/child-settled.ts` publishes the same settlement into its prompt).
 */

/** The thread the panel draws: its `threadId` panel param, `''` for a panel the palette opened without one. */
const threadOf = (params: Readonly<Record<string, string>>): string => params['threadId'] ?? ''

/** The states a run never leaves: a child in one of them has settled, so its row needs no live watch. */
const settledStates: ReadonlySet<string> = new Set(['completed', 'failed', 'cancelled'])

/** How much of the child's task and latest result one row shows: an index of children, never a transcript. */
const lineLimit = 200

const oneLine = (text: string, max: number): string => {
  const flat = text.replaceAll(/\s+/gu, ' ').trim()
  return flat.length <= max ? flat : `${flat.slice(0, Math.max(0, max - 1))}…`
}

/** The interrupt's answer, decoded here so this island holds no contract of the agent loop (an optional plugin). */
const Interrupted = Schema.Struct({ runId: Schema.String, state: Schema.String })
const decodeInterrupted = Schema.decodeUnknownEffect(Interrupted)

export const SubagentsMessage = UiSchema.TaggedEnum({
  Loaded: { threadId: Schema.String, children: Schema.Array(ChildStatus) },
  Failed: { message: Schema.String },
  /** Show the child's thread: the shell opens or focuses that thread's tab. */
  ClickedOpen: { threadId: Schema.String },
  /** Stop was pressed: the row asks once more before anything is interrupted. */
  ClickedStop: { runId: Schema.String },
  ClickedKeep: {},
  ConfirmedStop: { runId: Schema.String },
  Stopped: { runId: Schema.String, state: Schema.String },
  /** A child's run moved: a settled one re-reads the list, so a report that landed with it shows at once. */
  ChildMoved: { runId: Schema.String, state: Schema.String },
  /** The coordinator's thread gained a message: `delegation.report` marks the rows it carried as reported. */
  ThreadMoved: {},
  Refreshed: {},
})

/** `agent.children` for the panel's thread: the children, their state and whether they reported. */
export class LoadChildren extends Command.Service<LoadChildren>()('subagents-island/LoadChildren', {
  args: {},
  success: SubagentsMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const params = yield* IslandParams
      const threadId = threadOf(params)
      return () =>
        threadId === ''
          ? Effect.succeed(SubagentsMessage.Loaded({ threadId: '', children: [] }))
          : client.invoke(agentChildren, { threadId }).pipe(
              Effect.match({
                onSuccess: children => SubagentsMessage.Loaded({ threadId, children }),
                onFailure: error => SubagentsMessage.Failed({ message: describeError(error) }),
              }),
            )
    }),
  )
}

/**
 * `agent.interrupt` on one child's run, by operation id: the agent loop is an optional plugin of a kernel that runs
 * delegation (a coordinator can be driven by an external agent runtime), and a kernel without it answers the call as
 * unexposed, which the notice names.
 */
/** Stopping a child is a person's decision, asked in the page dialog: a yes is `ConfirmedStop`, a no keeps it running. */
export class AskStop extends Command.Service<AskStop>()('subagents-island/AskStop', {
  args: { runId: Schema.String, title: Schema.String },
  success: SubagentsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const dialogs = yield* PageDialog
      return ({ runId, title }: { readonly runId: string; readonly title: string }) =>
        askPerson<typeof SubagentsMessage.Type>(dialogs, {
          plugin: 'delegation',
          title: `Stop “${title}”?`,
          body: 'It ends cancelled at its next step, and its thread keeps what it wrote.',
          confirmLabel: 'Stop the child',
          tone: 'danger',
          yes: SubagentsMessage.ConfirmedStop({ runId }),
          no: SubagentsMessage.ClickedKeep(),
          busy: message => SubagentsMessage.Failed({ message }),
        })
    }),
  )
}

export class StopChild extends Command.Service<StopChild>()('subagents-island/StopChild', {
  args: { runId: Schema.String },
  success: SubagentsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ runId }: { readonly runId: string }) =>
        client.invokeById('agent.interrupt', { runId, reason: 'Stopped from the Subagents panel.' }).pipe(
          Effect.flatMap(value => decodeInterrupted(value)),
          Effect.match({
            onSuccess: run => SubagentsMessage.Stopped({ runId: run.runId, state: run.state }),
            onFailure: error => SubagentsMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

const styles = {
  row: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1,
    paddingBlock: 1.25,
    paddingInline: 1.75,
    '& + &': { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' },
  }),
  head: css.class({ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 1.5, flexWrap: 'wrap' }),
  title: css.class({ fontWeight: 'medium', fontSize: 'sm', overflowWrap: 'anywhere' }),
  facts: css.class({ color: 'fg-muted', fontSize: 'sm', fontVariantNumeric: 'tabular-nums' }),
  task: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm', overflowWrap: 'anywhere' }),
  result: css.class({ margin: 0, fontSize: 'sm', fontFamily: 'mono', overflowWrap: 'anywhere' }),
  actions: css.class({ display: 'flex', flexWrap: 'wrap', gap: 1 }),
}

const SubagentsModel = Schema.Struct({
  threadId: Schema.String,
  children: Schema.Array(ChildStatus),
  /** The child whose Stop is waiting for its confirm: nothing is interrupted until this row's own button is pressed. */
  confirming: Schema.NullOr(Schema.String),
  notice: Schema.String,
  error: Schema.String,
  busy: Schema.Boolean,
})

type SubagentsModel = typeof SubagentsModel.Type

const SubagentsDef = Html.component({ name: 'Subagents', model: SubagentsModel, message: SubagentsMessage, events: IslandEvents })

/** What the row says under its title: the run state, the agent that ran it, and whether it reported back. */
const facts = (row: ChildStatus): string => `${row.state} · ${row.agent ?? 'no agent named'} · ${row.reported ? 'reported' : 'not reported'}`

/** One child: its title and facts, its task, the first line it answered with, and the two things a person decides. */
const rowView = SubagentsDef.fragment((h, model: SubagentsModel, row: ChildStatus) =>
  h.li
    .key(row.runId)
    .attr('data-child', row.runId)
    .attr('data-child-state', row.state)
    .attr('data-child-reported', String(row.reported))
    .class(styles.row)
    .children(
      h.div.class(styles.head).children(h.span.class(styles.title).children(row.title), h.span.class(styles.facts).children(facts(row))),
      h.p.class(styles.task).children(oneLine(row.task, lineLimit)),
      row.result === null ? [] : h.p.attr('data-child-result', row.runId).class(styles.result).children(oneLine(row.result, lineLimit)),
      h.div.class(styles.actions).children(
        Button(h, { props: { type: 'button', disabled: model.busy }, onPress: SubagentsMessage.ClickedOpen({ threadId: row.threadId }) })
          .attr('data-child-open', row.runId)
          .attr('aria-label', `Open the thread of ${row.title}`)
          .class(buttonClasses.secondarySm)
          // Enter is handled here, with the button's own native activation cancelled, so a keyboard and a click open the
          // thread once, never twice.
          .on('keydown', ({ key }) => (key === 'Enter' ? SubagentsMessage.ClickedOpen({ threadId: row.threadId }) : undefined), { preventDefault: true })
          .children('Open'),
        settledStates.has(row.state)
          ? []
          : Button(h, { props: { type: 'button', disabled: model.busy }, onPress: SubagentsMessage.ClickedStop({ runId: row.runId }) })
              .attr('data-child-stop', row.runId)
              .attr('aria-label', `Stop ${row.title}`)
              .class(buttonClasses.secondarySm)
              .children('Stop'),
      ),
    ),
)

export const SubagentsNoDeps = SubagentsDef.make({
  init: $ => $.set({ threadId: '', children: [], confirming: null, notice: '', error: '', busy: false }).run(LoadChildren.make()),
  update: {
    Loaded: ($, { threadId, children }) => $.evolve({ threadId, children, busy: false, error: '', confirming: null }),
    Failed: ($, { message }) => $.evolve({ busy: false, error: message }),
    ClickedOpen: ($, { threadId }) =>
      // The shell's thread kind: the child's thread opens in a thread tab, or focuses the one it already has.
      $.emit(IslandEvents.OpenPanel({ kind: 'thread', params: { threadId } })),
    ClickedStop: ($, { runId }) => {
      const title = $.model.children.find(child => child.runId === runId)?.title ?? runId
      return $.evolve({ confirming: runId, notice: '', error: '' }).run(AskStop.make({ runId, title }))
    },
    ClickedKeep: $ => $.evolve({ confirming: null }),
    ConfirmedStop: ($, { runId }) => $.evolve({ confirming: null, busy: true, notice: '', error: '' }).run(StopChild.make({ runId })),
    Stopped: ($, { runId, state }) =>
      $.evolve({
        busy: false,
        notice: 'Stopping the child: it ends cancelled at its next step, and its thread keeps what it wrote.',
        children: $.model.children.map(row => (row.runId === runId ? { ...row, state } : row)),
      }),
    ChildMoved: ($, { runId, state }) =>
      settledStates.has(state)
        ? // The settlement is what the coordinator is woken for: read the row again rather than guess that it reported.
          $.evolve({ busy: true }).run(LoadChildren.make())
        : $.evolve({ children: $.model.children.map(row => (row.runId === runId ? { ...row, state } : row)) }),
    ThreadMoved: $ => $.evolve({ busy: true }).run(LoadChildren.make()),
    Refreshed: $ => $.evolve({ busy: true, error: '', notice: '' }).run(LoadChildren.make()),
  },
  subscriptions: ({ model }) => [
    // The runs a row follows, read live: keyed by the child run ids, so a child that starts after the panel opened
    // still arrives (its run is watched by id, not by the state the first read happened to see).
    model.children.length === 0
      ? false
      : Subscription.make(
          'children',
          model.children
            .map(row => row.runId)
            .sort()
            .join(','),
          (key: string) => {
            const watched = new Set(key.split(','))
            return Stream.unwrap(KernelClient.use(client => Effect.succeed(client.stream(runsWatch, { fromNow: true })))).pipe(
              Stream.filterMap(event =>
                event.event._tag === 'Lifecycle' && watched.has(event.runId)
                  ? Result.succeed(SubagentsMessage.ChildMoved({ runId: event.runId, state: event.event.state }))
                  : Result.fail(undefined),
              ),
              // A dropped watch leaves the rows to the next read: nothing to report, and no timer to retry with.
              Stream.catchCause(() => Stream.empty),
            )
          },
        ),
    // The coordinator's thread: `delegation.report` posts the children's results there, which is the report itself.
    model.threadId === ''
      ? false
      : Subscription.make('thread', model.threadId, (threadId: string) =>
          Stream.unwrap(KernelClient.use(client => Effect.succeed(client.stream(messagesWatch, { thread: threadId, tail: 1 })))).pipe(
            Stream.map(() => SubagentsMessage.ThreadMoved()),
            Stream.catchCause(() => Stream.empty),
          ),
        ),
  ],
  view: (h, model) =>
    h.section
      .attr('id', 'subagents-panel')
      .attr('aria-busy', String(model.busy))
      .attr('data-panel-page', '')
      .class(panelClasses.pageLane)
      .children(
        PanelParts.header(h, { title: 'Subagents', subtitle: 'The agents this thread started, what each one does and what it answered.' }),
        model.error === ''
          ? h.p.attr('id', 'subagents-error').attr('data-subagents-error', '')
          : h.p.attr('id', 'subagents-error').attr('data-subagents-error', '').attr('role', 'alert').class(panelClasses.error).children(model.error),
        model.notice === ''
          ? []
          : h.p.attr('id', 'subagents-notice').attr('data-subagents-notice', '').attr('role', 'status').class(panelClasses.note).children(model.notice),
        // A panel restored without its thread has none to read, and the recovery is the way that gives it one.
        model.threadId === ''
          ? h.p
              .attr('data-subagents-untargeted', '')
              .class(panelClasses.note)
              .children('This panel shows one thread’s subagents: open a thread, then ⌘K “Open Subagents” opens them beside it.')
          : model.children.length === 0
            ? model.error === ''
              ? h.div.attr('data-subagents-empty', '').children(
                  PanelParts.empty(h, {
                    icon: panelIcons.users,
                    title: 'No subagent yet',
                    text: 'An agent starts them with agent.delegate, and each one appears here as it starts.',
                  }),
                )
              : []
            : h.ul
                .attr('id', 'subagents-list')
                .attr('data-subagents-list', '')
                .class(panelClasses.list)
                .children(...model.children.map(row => rowView(h, model, row))),
        h.div.class(styles.actions).children(
          Button(h, { props: { type: 'button', disabled: model.busy || model.threadId === '' }, onPress: SubagentsMessage.Refreshed() })
            .attr('data-subagents-refresh', '')
            .class(buttonClasses.secondarySm)
            .children('Refresh'),
        ),
      ),
})

/** What the panel tells the shell: the one upward event an island has (`effect-ui/island.ts`). */
export const SubagentsEvents = IslandEvents

/** Subagents on Effect UI: its read, its interrupt and its navigation all run through the page's connection. */
export const Subagents = SubagentsNoDeps.pipe(
  Component.provide([LoadChildren.layer, StopChild.layer, AskStop.layer.pipe(Layer.provide(PageDialog.layer))], { local: true }),
)

export default { component: Subagents, events: SubagentsEvents } satisfies IslandModule

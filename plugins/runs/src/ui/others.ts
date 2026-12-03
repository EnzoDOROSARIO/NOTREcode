import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { css } from '@maocode/design/css'
import { IslandEvents, IslandParams, type IslandModule, PluginUrl } from '@maocode/web-plugin'
import { KernelClient } from '@maocode/web-plugin/client'
import { buttonClasses } from '@maocode/web-plugin/button-classes'
import { inlineError, settingsNote, settingsPanel } from '@maocode/web-plugin/design'
import { describeError } from '@maocode/web-plugin/errors'
import { Effect, Schema } from 'effect'

/**
 * The "Other agents" panel (batch I, IN9 — Pine 0.67's sidebar): the runs that are live right now, beside the thread you
 * watch, so the agents still working are one row away instead of one panel per thread. Nothing new on the server: it
 * reads `runs.list` with the two states a run waits in (`running`, `parked`) and draws the newest twenty.
 *
 * Each instance hides the runs of the thread it was opened for — `IslandParams['threadId']`, or this view's own URL
 * parameter (`?p.others.threadId=<thread>`) — and an instance opened with no thread lists every run, so the panel is
 * useful on its own too. What it holds (which thread it hides, whether it is collapsed) stays in the instance: two
 * panels side by side keep their own (Writing-plugins rule 7).
 *
 * An Effect UI island (`apps/web/src/web/effect-ui/island.ts`): it reads through the page's own connection and the shell
 * gives it a panel kind from the plugin's own `ui-metadata.ts` (`contributeUi`), never a line in `apps/web`. The
 * operation is reached by id and the answer is decoded with the fields this view draws, so a kernel whose runs plugin
 * predates a field still draws its panel. A row opens its thread with the island's one upward event
 * (`IslandEvents.OpenPanel`), never `location`: the shell owns the address bar.
 *
 * No timer: a run that starts or parks shows up when a person asks for it with Refresh or reopens the panel — the panel
 * spends no wakeups on a list nobody watches.
 */

/**
 * One live run, as `runs.list` answers it: only what a row draws. `kind` is the agent that drives it, `state` the run's
 * lifecycle state, and the pending approval or wait is the run's latest step line — what it is doing instead of finishing.
 */
export const OtherRun = Schema.Struct({
  runId: Schema.String,
  /** The run kind: the agent or workflow driving this run. */
  kind: Schema.String,
  threadId: Schema.NullOr(Schema.String),
  state: Schema.String,
  /** Why a run parked or failed, when the summary carries a reason. */
  reason: Schema.NullOr(Schema.String),
  pendingApproval: Schema.NullOr(Schema.Struct({ reason: Schema.String })),
  pendingWait: Schema.NullOr(Schema.Struct({ kind: Schema.String, until: Schema.NullOr(Schema.Number), event: Schema.NullOr(Schema.String) })),
  createdAt: Schema.Number,
  updatedAt: Schema.Number,
})
export type OtherRun = typeof OtherRun.Type

/** How many runs one read asks for: a panel of the newest live agents, not an archive. */
const runLimit = 20

/** The states a run is live in: `parked` is `waitingApproval` or `paused`, the two nothing drives on its own. */
const liveStates = ['running', 'parked']

export const OthersMessage = UiSchema.TaggedEnum({
  Loaded: { runs: Schema.Array(OtherRun), focused: Schema.String },
  Failed: { message: Schema.String },
  ClickedRefresh: {},
  ClickedOpen: { thread: Schema.String },
  ClickedCollapse: {},
})

/** `runs.list`: the runs that are live now, newest first, and the thread this instance hides. */
export class LoadOthers extends Command.Service<LoadOthers>()('runs-island/LoadOthers', {
  args: {},
  success: OthersMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const params = yield* IslandParams
      const focused = params['threadId'] ?? ''
      return () =>
        client.invokeById('runs.list', { states: liveStates, limit: runLimit }).pipe(
          Effect.flatMap(value => Schema.decodeUnknownEffect(Schema.Array(OtherRun))(value)),
          Effect.match({
            onSuccess: runs => OthersMessage.Loaded({ runs, focused }),
            onFailure: error => OthersMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

const styles = {
  head: css.class({ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1.5, flexWrap: 'wrap' }),
  count: css.class({ color: 'fg-muted', fontSize: 'sm', fontVariantNumeric: 'tabular-nums' }),
  list: css.class({ margin: 0, padding: 0, borderWidth: '1px', borderStyle: 'solid', borderColor: 'border', borderRadius: 'lg', listStyle: 'none' }),
  item: css.class({ '& + &': { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' } }),
  // The row is the button: a thumb reaches the whole line, and a keyboard reaches it from the list's first stop.
  row: css.class({
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'stretch',
    gap: 0.5,
    width: '100%',
    minHeight: '44px',
    paddingBlock: 1.25,
    paddingInline: 1.75,
    borderWidth: 0,
    borderRadius: 0,
    color: 'fg',
    textAlign: 'start',
    whiteSpace: 'normal',
    _hover: { backgroundColor: 'bg-hover' },
  }),
  line: css.class({ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 1.5, flexWrap: 'wrap' }),
  agent: css.class({ fontWeight: 'medium', fontSize: 'sm', overflowWrap: 'anywhere' }),
  facts: css.class({ color: 'fg-muted', fontSize: 'sm', fontVariantNumeric: 'tabular-nums' }),
  thread: css.class({ color: 'fg-muted', fontSize: 'sm', fontFamily: 'mono', overflowWrap: 'anywhere' }),
  step: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm', overflowWrap: 'anywhere' }),
  actions: css.class({ display: 'flex', flexWrap: 'wrap', gap: 1 }),
}

const OthersModel = Schema.Struct({
  runs: Schema.Array(OtherRun),
  /** The thread this instance hides; empty means every run, which is what a panel opened on its own draws. */
  focused: Schema.String,
  /** Whether this instance folded its list away; the other panels of this kind keep theirs open. */
  collapsed: Schema.Boolean,
  notice: Schema.String,
  error: Schema.String,
  busy: Schema.Boolean,
})

type OthersModel = typeof OthersModel.Type

const OthersDef = Html.component({ name: 'Others', model: OthersModel, message: OthersMessage, events: IslandEvents })

/** How long a run has been live, from its first write to its last: the age a person reads, not a wall clock. */
const age = (run: OtherRun): string => {
  const ms = Math.max(0, run.updatedAt - run.createdAt)
  if (ms < 1_000) return `${ms} ms`
  if (ms < 60_000) return `${(ms / 1_000).toFixed(1)} s`
  return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1_000)}s`
}

/** `2026-11-29 14:02` in UTC: when a parked run's timer fires, the same in every reader's browser. */
const moment = (at: number): string => new Date(at).toISOString().slice(0, 16).replace('T', ' ')

/** What the run is doing instead of finishing: its pending decision or wait, else the reason it carries. */
const step = (run: OtherRun): string => {
  if (run.pendingApproval !== null) return `Waiting for approval: ${run.pendingApproval.reason}`
  if (run.pendingWait !== null) {
    const { kind, until, event } = run.pendingWait
    if (kind === 'child') return `Waiting for child run ${event ?? ''}`
    return `Waiting for ${kind}${until === null ? '' : ` until ${moment(until)}`}`
  }
  return run.reason ?? ''
}

/** The runs this instance lists: every live run but the focused thread's own. */
const listed = (model: OthersModel): ReadonlyArray<OtherRun> => (model.focused === '' ? model.runs : model.runs.filter(run => run.threadId !== model.focused))

/** One live run, as one button: the agent and its state, the thread it drives, then its latest step. */
const rowView = OthersDef.fragment((h, model: OthersModel, run: OtherRun) => {
  const thread = run.threadId
  const content = [
    h.span.class(styles.line).children(h.span.class(styles.agent).children(run.kind), h.span.class(styles.facts).children(`${run.state} · ${age(run)}`)),
    h.span.class(styles.thread).children(thread === null ? 'no thread' : `thread ${thread.slice(0, 8)}`),
    step(run) === '' ? [] : h.span.attr('data-other-step', run.runId).class(styles.step).children(step(run)),
  ]
  return h.li
    .key(run.runId)
    .attr('data-other', run.runId)
    .class(styles.item)
    .children(
      // A run with no thread has nothing to open: the row stays text instead of offering an action that goes nowhere.
      thread === null
        ? h.div.class(styles.row).children(...content)
        : Button(h, { props: { type: 'button', disabled: model.busy }, onPress: OthersMessage.ClickedOpen({ thread }) })
            .attr('data-other-open', run.runId)
            .attr('aria-label', `Open the thread of ${run.kind} run ${run.runId}`)
            .class(styles.row)
            .children(...content),
    )
})

export const OthersNoDeps = OthersDef.make({
  init: $ => $.set({ runs: [], focused: '', collapsed: false, notice: '', error: '', busy: false }).run(LoadOthers.make()),
  update: {
    Loaded: ($, { runs, focused }) => $.evolve({ runs, focused, busy: false, error: '' }),
    Failed: ($, { message }) => $.evolve({ busy: false, error: message }),
    ClickedRefresh: $ => $.evolve({ busy: true, error: '' }).run(LoadOthers.make()),
    ClickedCollapse: $ => $.evolve({ collapsed: !$.model.collapsed }),
    // One upward event, never a navigation: the shell owns the address bar and the panel that opens.
    ClickedOpen: ($, { thread }) => $.emit(IslandEvents.OpenPanel({ kind: 'thread', params: { threadId: thread } })),
  },
  view: (h, model) => {
    const runs = listed(model)
    return h.section
      .attr('id', 'others-panel')
      .attr('data-others-panel', '')
      .attr('aria-busy', String(model.busy))
      .class(settingsPanel)
      .children(
        model.error === ''
          ? h.p.attr('id', 'others-error').attr('data-others-error', '')
          : h.p.attr('id', 'others-error').attr('data-others-error', '').attr('role', 'alert').class(inlineError).children(model.error),
        model.notice === ''
          ? []
          : h.p.attr('id', 'others-notice').attr('data-others-notice', '').attr('role', 'status').class(settingsNote).children(model.notice),
        h.div.class(styles.head).children(
          h.span
            .attr('data-others-count', '')
            .class(styles.count)
            .children(model.busy ? 'Reading…' : `${runs.length} ${runs.length === 1 ? 'other agent' : 'other agents'}`),
          h.div.class(styles.actions).children(
            Button(h, { props: { type: 'button' }, onPress: OthersMessage.ClickedCollapse() })
              .attr('data-others-collapse', '')
              .attr('aria-expanded', String(!model.collapsed))
              .class(buttonClasses.ghostSm)
              .children(model.collapsed ? 'Expand' : 'Collapse'),
          ),
        ),
        // Folded away is a folded list, not an empty one: the count above still says how many are working.
        model.collapsed
          ? []
          : runs.length === 0
            ? model.error === ''
              ? h.p
                  .attr('data-others-empty', '')
                  .class(settingsNote)
                  .children('No other agent is live: a turn in another thread shows up here while it runs or waits on you. Refresh reads again.')
              : []
            : h.ul
                .attr('id', 'others-list')
                .attr('data-others-list', '')
                .class(styles.list)
                .children(...runs.map(run => rowView(h, model, run))),
        h.div.class(styles.actions).children(
          Button(h, { props: { type: 'button', disabled: model.busy }, onPress: OthersMessage.ClickedRefresh() })
            .attr('data-others-refresh', '')
            .class(buttonClasses.ghostSm)
            .children('Refresh'),
        ),
      )
  },
})

/** What the panel tells the shell: the one upward event an island has (`effect-ui/island.ts`). */
export const OthersEvents = IslandEvents

/** The URL parameters this view owns: the thread whose own runs it leaves out, so a link to it is shareable. */
export const urlParams = PluginUrl.declare({ threadId: Schema.optionalKey(Schema.String) })

/** Other agents on Effect UI: its one read runs through the page's connection, and a row opens a thread. */
export const Others = OthersNoDeps.pipe(Component.provide([LoadOthers.layer], { local: true }))

export default { component: Others, events: OthersEvents, urlParams } satisfies IslandModule

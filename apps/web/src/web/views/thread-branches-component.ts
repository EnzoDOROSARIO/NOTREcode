import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html, HtmlCommand } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { agentsList } from '@maocode/agent-loop/contracts'
import { threadsHandoff } from '@maocode/handoff/contracts'
import { type Message as ThreadMessage, ThreadDiff, threadsDiff, threadsFork, threadsTree, ThreadTree, type ThreadTreeNode } from '@maocode/threads/contracts'
import { Effect, Schema, Stream } from 'effect'
import { classes, inlineError, phoneTargets, srOnly, truncate } from '../design/common.ts'
import { css } from '../design/css.ts'
import { describeError } from '../errors.ts'
import { iconMasks } from '../icons.ts'
import { KernelClient } from '../kernel-client.ts'
import { buttonClasses } from '../ui/button-classes.ts'
import { headerId, ThreadHeaderFacts, threadHeaderChannels } from './thread-header-facts.ts'

/**
 * The thread's branches (G5/G16) as an Effect UI component: a header button opening a sheet with the lineage tree
 * (`threads.tree`: forks, imports, subagents, handoffs), a compare view of a branch against this thread
 * (`threads.diff`), "Branch from here" (`threads.fork`) and a handoff to another agent or runtime
 * (`threads.handoff`). The thread comes down the tab's header channel; a thread it opens, the panel opens.
 */

const HandoffMode = Schema.Literals(['summarize', 'continue'])

const ThreadBranchesProps = Schema.Struct({
  /** The layout's panel id: the channel the thread panel publishes this tab's header facts on. */
  panel: Schema.String,
})

export const ThreadBranchesMessage = UiSchema.TaggedEnum({
  Received: { facts: ThreadHeaderFacts },
  Toggled: {},
  Closed: {},
  Focused: {},
  Loaded: { tree: ThreadTree, agents: Schema.Array(Schema.String) },
  Failed: { message: Schema.String },
  Compared: { otherId: Schema.String },
  DiffLoaded: { diff: ThreadDiff },
  ClosedDiff: {},
  Forked: {},
  ChoseAgent: { agent: Schema.String },
  ChoseMode: { mode: HandoffMode },
  HandedOff: {},
  Opened: { threadId: Schema.String, title: Schema.String, runId: Schema.NullOr(Schema.String) },
})
type ThreadBranchesMessage = typeof ThreadBranchesMessage.Type

/** What the sheet asks the panel for: open a thread (a branch from the tree, a new fork, a handoff) and follow its run. */
export const ThreadBranchesEvents = UiSchema.TaggedEnum({
  OpenThread: { threadId: Schema.String, title: Schema.String, runId: Schema.NullOr(Schema.String) },
})

const ThreadBranchesModel = Schema.Struct({
  facts: ThreadHeaderFacts,
  open: Schema.Boolean,
  tree: Schema.NullOr(ThreadTree),
  diff: Schema.NullOr(ThreadDiff),
  agents: Schema.Array(Schema.String),
  agent: Schema.String,
  mode: HandoffMode,
  busy: Schema.Boolean,
  error: Schema.String,
})
type ThreadBranchesModel = typeof ThreadBranchesModel.Type

const failed = (error: unknown) => Effect.succeed(ThreadBranchesMessage.Failed({ message: describeError(error) }))

export class LoadBranches extends Command.Service<LoadBranches>()('thread-branches/LoadBranches', {
  args: { threadId: Schema.String },
  success: ThreadBranchesMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ threadId }) =>
        Effect.all([client.invoke(threadsTree, { threadId }), client.invoke(agentsList, {}).pipe(Effect.orElseSucceed(() => []))], { concurrency: 2 }).pipe(
          Effect.map(([tree, agents]) => ThreadBranchesMessage.Loaded({ tree, agents: agents.map(agent => agent.id) })),
          Effect.catch(failed),
        )
    }),
  )
}

export class CompareBranches extends Command.Service<CompareBranches>()('thread-branches/CompareBranches', {
  args: { threadId: Schema.String, otherId: Schema.String },
  success: ThreadBranchesMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ threadId, otherId }) =>
        client.invoke(threadsDiff, { threadId, otherThreadId: otherId, limit: 20 }).pipe(
          Effect.map(diff => ThreadBranchesMessage.DiffLoaded({ diff })),
          Effect.catch(failed),
        )
    }),
  )
}

export class ForkThread extends Command.Service<ForkThread>()('thread-branches/ForkThread', {
  args: { threadId: Schema.String },
  success: ThreadBranchesMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ threadId }) =>
        client.invoke(threadsFork, { threadId }).pipe(
          Effect.map(thread => ThreadBranchesMessage.Opened({ threadId: thread.id, title: thread.title, runId: null })),
          Effect.catch(failed),
        )
    }),
  )
}

export class HandOff extends Command.Service<HandOff>()('thread-branches/HandOff', {
  args: { threadId: Schema.String, agent: Schema.String, mode: HandoffMode, title: Schema.String },
  success: ThreadBranchesMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ threadId, agent, mode, title }) =>
        client.invoke(threadsHandoff, { threadId, to: { agent }, mode }).pipe(
          Effect.map(result =>
            ThreadBranchesMessage.Opened({
              threadId: result.handoff.threadId,
              title: mode === 'summarize' ? `${title} (handoff)` : title,
              runId: result.runId,
            }),
          ),
          Effect.catch(failed),
        )
    }),
  )
}

/** The header button: Escape and Close give focus back to it. */
const BranchesButton = Html.ref('BranchesButton', 'button')

/** A message's first text line; tool calls and results have none. */
const firstLine = (message: ThreadMessage) =>
  message.parts.flatMap(part => (part._tag === 'Text' ? [part.text.split('\n')[0] ?? ''] : []))[0] ?? '(tool activity)'

const titleOf = (model: ThreadBranchesModel) => model.tree?.nodes.find(node => node.thread.id === model.facts.threadId)?.thread.title ?? ''

const kindLabel = (node: ThreadTreeNode) =>
  node.parent === null ? 'root' : node.parent.seq === null ? node.parent.kind : `${node.parent.kind}@${node.parent.seq}`

const styles = {
  anchor: css.class({ position: 'relative', display: 'inline-flex', flex: 'none' }),
  button: css.class({ width: '30px', minWidth: '30px', height: '30px', minHeight: '30px', padding: 0 }),
  panel: css.class({
    position: 'fixed',
    top: '56px',
    right: '16px',
    zIndex: 20,
    display: 'grid',
    gap: 1,
    width: '380px',
    maxHeight: 'calc(100dvh - 72px)',
    overflowY: 'auto',
    padding: 1.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    boxShadow: 'raised',
    phone: { $raw: { right: '8px', left: '8px' }, width: 'auto' },
  }),
  head: css.class({ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }),
  heading: css.class({ margin: 0, fontSize: 'sm', fontWeight: 'medium' }),
  tree: css.class({ display: 'grid', gap: 0.25, margin: 0, padding: 0, listStyle: 'none' }),
  node: css.class({
    display: 'flex',
    paddingRight: 0.5,
    alignItems: 'center',
    gap: 0.5,
    minHeight: '32px',
    borderRadius: 'md',
    fontSize: 'sm',
    '&[aria-current="true"]': { backgroundColor: 'bg-muted', fontWeight: 'medium' },
    '&[data-archived="true"]': { color: 'fg-muted' },
  }),
  open: css.class({
    flex: 1,
    minWidth: 0,
    display: 'flex',
    alignItems: 'center',
    gap: 0.5,
    minHeight: '32px',
    paddingInline: 0.5,
    border: 'none',
    backgroundColor: 'transparent',
    color: 'inherit',
    font: 'inherit',
    textAlign: 'left',
    cursor: 'pointer',
  }),
  kind: css.class({ flex: 'none', color: 'fg-muted', fontSize: 'xs', fontVariantNumeric: 'tabular-nums' }),
  count: css.class({ flex: 'none', color: 'fg-muted', fontSize: 'xs', fontVariantNumeric: 'tabular-nums' }),
  actions: css.class({ display: 'grid', gap: 0.75, borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border', paddingTop: 1 }),
  handoff: css.class({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 0.5 }),
  select: css.class({
    minWidth: '120px',
    flex: '1 1 120px',
    height: '32px',
    paddingBlock: 0,
    paddingInline: 1,
    phone: { height: '44px' },
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg',
    color: 'fg',
    fontSize: 'sm',
  }),
  diff: css.class({ display: 'grid', gap: 1, gridTemplateColumns: '1fr 1fr', phone: { gridTemplateColumns: '1fr' } }),
  side: css.class({ display: 'grid', gap: 0.25, alignContent: 'start', minWidth: 0, margin: 0, padding: 0, listStyle: 'none', fontSize: 'xs' }),
  sideHead: css.class({ color: 'fg-muted', fontWeight: 'medium' }),
  note: css.class({ margin: 0, color: 'fg-muted', fontSize: 'xs' }),
}

const ThreadBranchesDef = Html.component({
  name: 'ThreadBranches',
  props: ThreadBranchesProps,
  model: ThreadBranchesModel,
  message: ThreadBranchesMessage,
  events: ThreadBranchesEvents,
})

type View = Html.H<ThreadBranchesMessage>

const side = (h: View, label: string, messages: ReadonlyArray<ThreadMessage>, after: number) =>
  h.ul
    .class(styles.side)
    .attr('aria-label', label)
    .children(
      h.li.class(classes(styles.sideHead, truncate)).children(`${label} · +${after}`),
      ...(messages.length === 0
        ? [h.li.class(styles.note).children('nothing after the fork point')]
        : messages.map(message =>
            h.li
              .key(message.id)
              .class(truncate)
              .attr('title', firstLine(message))
              .children(`${message.seq} ${message.author.id}: ${firstLine(message)}`),
          )),
    )

export const ThreadBranchesNoDeps = ThreadBranchesDef.make({
  init: $ =>
    $.set({
      facts: threadHeaderChannels.of($.props.panel).current(),
      open: false,
      tree: null,
      diff: null,
      agents: [],
      agent: '',
      mode: 'summarize',
      busy: false,
      error: '',
    }),
  subscriptions: $ => [
    Subscription.make('facts', threadHeaderChannels.of($.props.panel).changes.pipe(Stream.map(facts => ThreadBranchesMessage.Received({ facts })))),
  ],
  update: {
    // The sheet belongs to the thread it was opened for: another thread in the tab closes it.
    Received: ($, { facts }) => (facts.threadId === $.model.facts.threadId ? $.evolve({ facts }) : $.evolve({ facts, open: false })),
    Toggled: $ =>
      $.model.open
        ? $.evolve({ open: false })
        : $.evolve({ open: true, diff: null, busy: true, error: '' }).run(LoadBranches.make({ threadId: $.model.facts.threadId })),
    Closed: $ => $.evolve({ open: false }).run(HtmlCommand.focus(BranchesButton, () => ThreadBranchesMessage.Focused())),
    Focused: $ => $,
    Loaded: ($, { tree, agents }) =>
      $.evolve({ tree, agents, agent: $.model.agent !== '' && agents.includes($.model.agent) ? $.model.agent : (agents[0] ?? ''), busy: false, error: '' }),
    Failed: ($, { message }) => $.evolve({ busy: false, error: message }),
    Compared: ($, { otherId }) => $.evolve({ busy: true, error: '' }).run(CompareBranches.make({ threadId: $.model.facts.threadId, otherId })),
    DiffLoaded: ($, { diff }) => $.evolve({ diff, busy: false }),
    ClosedDiff: $ => $.evolve({ diff: null }),
    Forked: $ => ($.model.busy ? $ : $.evolve({ busy: true, error: '' }).run(ForkThread.make({ threadId: $.model.facts.threadId }))),
    ChoseAgent: ($, { agent }) => $.evolve({ agent }),
    ChoseMode: ($, { mode }) => $.evolve({ mode }),
    HandedOff: $ =>
      $.model.busy || $.model.agent === ''
        ? $
        : $.evolve({ busy: true, error: '' }).run(
            HandOff.make({ threadId: $.model.facts.threadId, agent: $.model.agent, mode: $.model.mode, title: titleOf($.model) }),
          ),
    Opened: ($, { threadId, title, runId }) =>
      $.evolve({ open: false, busy: false, diff: null }).emit(ThreadBranchesEvents.OpenThread({ threadId, title, runId })),
  },
  view: (h, model) => {
    const id = (base: string) => headerId(model.facts, base)
    if (model.facts.threadId === '') return h.span

    const diffView = (diff: ThreadDiff) =>
      h.section
        .attr('id', id('branch-diff'))
        .attr('aria-label', `Compared with ${diff.right.thread.title}`)
        .children(
          h.div.class(styles.head).children(
            h.p.class(styles.note).children(`${diff.relation} · shared through seq ${diff.commonSeq}`),
            Button(h, { props: { type: 'button' }, onPress: ThreadBranchesMessage.ClosedDiff() })
              .attr('id', id('branch-diff-close'))
              .class(buttonClasses.ghostSm)
              .children('Back'),
          ),
          h.div
            .class(styles.diff)
            .children(side(h, 'This thread', diff.left.messages, diff.left.after), side(h, diff.right.thread.title, diff.right.messages, diff.right.after)),
        )

    const treeView = h.ul
      .attr('id', id('branch-tree'))
      .class(styles.tree)
      .attr('aria-label', 'Branches')
      .children(
        ...(model.tree?.nodes ?? []).map(node => {
          const current = node.thread.id === model.facts.threadId
          return h.li
            .key(node.thread.id)
            .class(styles.node)
            .attr('data-thread', node.thread.id)
            .attr('data-archived', node.thread.archivedAt === null ? 'false' : 'true')
            .attr('aria-current', current ? 'true' : 'false')
            .style({ paddingLeft: `${node.depth * 16}px` })
            .children(
              h.button
                .class(styles.open)
                .attr('type', 'button')
                .attr('title', node.thread.title)
                .on('click', ThreadBranchesMessage.Opened({ threadId: node.thread.id, title: node.thread.title, runId: null }))
                .children(h.span.class(truncate).children(node.thread.title), h.span.class(styles.kind).children(kindLabel(node))),
              h.span.class(styles.count).children(`${node.messages}`),
              current
                ? false
                : Button(h, { props: { type: 'button', disabled: model.busy }, onPress: ThreadBranchesMessage.Compared({ otherId: node.thread.id }) })
                    .attr('title', `Compare with ${node.thread.title}`)
                    .class(buttonClasses.ghostSm)
                    .children('Compare'),
            )
        }),
      )

    const actionsView = h.div
      .attr('id', id('branch-actions'))
      .class(styles.actions)
      .children(
        h.div.children(
          Button(h, { props: { type: 'button', disabled: model.busy }, onPress: ThreadBranchesMessage.Forked() })
            .attr('id', id('branch-fork'))
            .class(buttonClasses.ghostSm)
            .children('Branch from here'),
        ),
        h.div
          .attr('id', id('handoff-form'))
          .class(styles.handoff)
          .children(
            h.select
              .attr('id', id('handoff-agent'))
              .class(styles.select)
              .attr('aria-label', 'Hand off to')
              .value(model.agent)
              .on('change', ({ value }) => ThreadBranchesMessage.ChoseAgent({ agent: value }))
              .children(
                ...model.agents.map(agent =>
                  h.option
                    .key(agent)
                    .attr('value', agent)
                    .selected(agent === model.agent)
                    .children(agent),
                ),
              ),
            h.select
              .attr('id', id('handoff-mode'))
              .class(styles.select)
              .attr('aria-label', 'Handoff mode')
              .value(model.mode)
              .on('change', ({ value }) => ThreadBranchesMessage.ChoseMode({ mode: value === 'continue' ? 'continue' : 'summarize' }))
              .children(
                h.option
                  .attr('value', 'summarize')
                  .selected(model.mode === 'summarize')
                  .children('New thread'),
                h.option
                  .attr('value', 'continue')
                  .selected(model.mode === 'continue')
                  .children('This thread'),
              ),
            Button(h, { props: { type: 'button', disabled: model.busy || model.agent === '' }, onPress: ThreadBranchesMessage.HandedOff() })
              .attr('id', id('handoff-submit'))
              .class(buttonClasses.primarySm)
              .children('Hand off'),
          ),
      )

    return h.div.class(styles.anchor).children(
      Button(h, { element: h.button.ref(BranchesButton), props: { type: 'button' }, onPress: ThreadBranchesMessage.Toggled() })
        .attr('id', id('open-branches'))
        .class(classes(buttonClasses.icon, styles.button))
        .attr('title', 'Branches and handoff')
        .attr('aria-expanded', model.open ? 'true' : 'false')
        .attr('aria-haspopup', 'dialog')
        .attr('aria-controls', id('branches-sheet'))
        .children(h.span.class(iconMasks.branch).attr('aria-hidden', 'true'), h.span.class(srOnly).children('Branches')),
      model.open
        ? h.div
            .attr('id', id('branches-sheet'))
            .class(classes(styles.panel, phoneTargets))
            .attr('role', 'dialog')
            .attr('aria-label', 'Branches')
            .on('keydown', ({ key }) => (key === 'Escape' ? ThreadBranchesMessage.Closed() : undefined), { preventDefault: true })
            .children(
              h.div.class(styles.head).children(
                h.h2.class(styles.heading).children(`Branches · ${model.tree?.nodes.length ?? 0}`),
                Button(h, { props: { type: 'button' }, onPress: ThreadBranchesMessage.Closed() })
                  .attr('id', id('branches-close'))
                  .attr('aria-label', 'Close')
                  .class(buttonClasses.iconSm)
                  .children(h.span.class(iconMasks.close).attr('aria-hidden', 'true')),
              ),
              model.diff === null ? treeView : diffView(model.diff),
              actionsView,
              model.error === '' ? false : h.p.attr('id', id('branches-error')).class(inlineError).attr('role', 'alert').children(model.error),
            )
        : false,
    )
  },
})

/** The branches on Effect UI: their Commands read through the page's connection, provided by the island at mount. */
export const ThreadBranches = ThreadBranchesNoDeps.pipe(
  Component.provide(LoadBranches.layer),
  Component.provide(CompareBranches.layer),
  Component.provide(ForkThread.layer),
  Component.provide(HandOff.layer),
)

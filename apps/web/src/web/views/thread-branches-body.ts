import { agentsList } from '@maocode/agent-loop/contracts'
import { threadsHandoff } from '@maocode/handoff/contracts'
import { type Message as ThreadMessage, type ThreadDiff, threadsDiff, threadsFork, threadsTree, type ThreadTreeNode } from '@maocode/threads/contracts'
import { Effect, Option, Schema } from 'effect'
import { Command, type Update } from 'foldkit'
import type { HtmlBuilder } from 'foldkit/html'
import { defineView } from 'foldkit/submodel'
import type { Bundle } from 'foldkit-bundle'
import { Button } from 'foldkit-mixins-ui'
import { classes, inlineError, phoneTargets, truncate } from '../design/common.ts'
import { css } from '../design/css.ts'
import { describeError } from '../errors.ts'
import { icon } from '../icons.ts'
import { KernelClient } from '../kernel-client.ts'
import { branchesButton, type Inputs, Message, type Model } from './thread-branches.ts'
import { ButtonStyles } from '../ui/button.ts'
import { scopedId } from '../id-scope.ts'

/** Tells the shell to open a thread (a branch from the tree, a new fork, a handoff thread) and follow its run. */
const OpenThread = Schema.TaggedStruct('OpenThread', { threadId: Schema.String, title: Schema.String, runId: Schema.NullOr(Schema.String) })
export type ThreadBranchesOut = typeof OpenThread.Type

const failed = (error: unknown) => Effect.succeed(Message.Failed({ message: describeError(error) }))

const Load = Command.define('LoadBranches', {
  args: { threadId: Schema.String },
  messages: [Message.Loaded, Message.Failed],
  execute: ({ threadId }: { readonly threadId: string }) =>
    KernelClient.use(client =>
      Effect.all([client.invoke(threadsTree, { threadId }), client.invoke(agentsList, {}).pipe(Effect.orElseSucceed(() => []))], { concurrency: 2 }),
    ).pipe(
      Effect.map(([tree, agents]) => Message.Loaded({ tree, agents: agents.map(agent => agent.id) })),
      Effect.catch(failed),
    ),
})

/** A message's first text line; tool calls and results have none. */
const firstLine = (message: ThreadMessage) =>
  message.parts.flatMap(part => (part._tag === 'Text' ? [part.text.split('\n')[0] ?? ''] : []))[0] ?? '(tool activity)'

const Compare = Command.define('CompareBranches', {
  args: { threadId: Schema.String, otherId: Schema.String },
  messages: [Message.DiffLoaded, Message.Failed],
  execute: (args: { readonly threadId: string; readonly otherId: string }) =>
    KernelClient.use(client => client.invoke(threadsDiff, { threadId: args.threadId, otherThreadId: args.otherId, limit: 20 })).pipe(
      Effect.map(diff => Message.DiffLoaded({ diff })),
      Effect.catch(failed),
    ),
})

const Fork = Command.define('ForkThread', {
  args: { threadId: Schema.String },
  messages: [Message.Opened, Message.Failed],
  execute: ({ threadId }: { readonly threadId: string }) =>
    KernelClient.use(client => client.invoke(threadsFork, { threadId })).pipe(
      Effect.map(thread => Message.Opened({ threadId: thread.id, title: thread.title, runId: null })),
      Effect.catch(failed),
    ),
})

const Handoff = Command.define('HandOff', {
  args: { threadId: Schema.String, agent: Schema.String, mode: Schema.Literals(['summarize', 'continue']), title: Schema.String },
  messages: [Message.Opened, Message.Failed],
  execute: (args: { readonly threadId: string; readonly agent: string; readonly mode: 'summarize' | 'continue'; readonly title: string }) =>
    KernelClient.use(client => client.invoke(threadsHandoff, { threadId: args.threadId, to: { agent: args.agent }, mode: args.mode })).pipe(
      Effect.map(result =>
        Message.Opened({
          threadId: result.handoff.threadId,
          title: args.mode === 'summarize' ? `${args.title} (handoff)` : args.title,
          runId: result.runId,
        }),
      ),
      Effect.catch(failed),
    ),
})

const titleOf = (model: Model) => model.tree?.nodes.find(node => node.thread.id === model.threadId)?.thread.title ?? ''

const update = (model: Model, message: Message) =>
  Message.match<Update.ReturnWithOutMessage<Model, Message, ThreadBranchesOut, KernelClient>>(message, {
    Toggled: ({ threadId }) =>
      model.open && model.threadId === threadId
        ? { model: { ...model, open: false } }
        : { model: { ...model, open: true, threadId, diff: null, busy: true, error: '' }, commands: [Load({ threadId })] },
    Closed: () => ({ model: { ...model, open: false } }),
    Loaded: ({ tree, agents }) => ({
      model: { ...model, tree, agents, agent: model.agent !== '' && agents.includes(model.agent) ? model.agent : (agents[0] ?? ''), busy: false, error: '' },
    }),
    Failed: ({ message: error }) => ({ model: { ...model, busy: false, error } }),
    Compared: ({ otherId }) => ({
      model: { ...model, busy: true, error: '' },
      commands: [Compare({ threadId: model.threadId, otherId })],
    }),
    DiffLoaded: ({ diff }) => ({ model: { ...model, diff, busy: false } }),
    ClosedDiff: () => ({ model: { ...model, diff: null } }),
    Forked: () => (model.busy ? { model } : { model: { ...model, busy: true, error: '' }, commands: [Fork({ threadId: model.threadId })] }),
    ChoseAgent: ({ agent }) => ({ model: { ...model, agent } }),
    ChoseMode: ({ mode }) => ({ model: { ...model, mode } }),
    HandedOff: () =>
      model.busy || model.agent === ''
        ? { model }
        : {
            model: { ...model, busy: true, error: '' },
            commands: [Handoff({ threadId: model.threadId, agent: model.agent, mode: model.mode, title: titleOf(model) })],
          },
    Opened: ({ threadId, title, runId }) => ({
      model: { ...model, open: false, busy: false, diff: null },
      outMessage: OpenThread.make({ threadId, title, runId }),
    }),
  })

const IconStyle = ButtonStyles.icon
const GhostStyle = ButtonStyles.ghostSm
const SolidStyle = ButtonStyles.primarySm

const styles = {
  anchor: css.class({ position: 'relative', display: 'inline-flex', flex: 'none' }),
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

const kindLabel = (node: ThreadTreeNode) =>
  node.parent === null ? 'root' : node.parent.seq === null ? node.parent.kind : `${node.parent.kind}@${node.parent.seq}`

const side = (label: string, messages: ReadonlyArray<ThreadMessage>, after: number, h: HtmlBuilder<Message>) =>
  h.ul(
    [h.Class(styles.side), h.AriaLabel(label)],
    [
      h.li([h.Class(classes(styles.sideHead, truncate))], [`${label} · +${after}`]),
      ...(messages.length === 0
        ? [h.li([h.Class(styles.note)], ['nothing after the fork point'])]
        : messages.map(message => h.li([h.Class(truncate), h.Title(firstLine(message))], [`${message.seq} ${message.author.id}: ${firstLine(message)}`]))),
    ],
  )

const diffView = (diff: ThreadDiff, h: HtmlBuilder<Message>) =>
  h.section(
    [h.Id(scopedId('branch-diff')), h.AriaLabel(`Compared with ${diff.right.thread.title}`)],
    [
      h.div(
        [h.Class(styles.head)],
        [
          h.p([h.Class(styles.note)], [`${diff.relation} · shared through seq ${diff.commonSeq}`]),
          Button.view({ label: 'Back', style: GhostStyle, onClick: Message.ClosedDiff(), attributes: { button: [h.Id(scopedId('branch-diff-close'))] } }, h),
        ],
      ),
      h.div(
        [h.Class(styles.diff)],
        [side('This thread', diff.left.messages, diff.left.after, h), side(diff.right.thread.title, diff.right.messages, diff.right.after, h)],
      ),
    ],
  )

const treeView = (model: Model, h: HtmlBuilder<Message>) =>
  h.ul(
    [h.Id(scopedId('branch-tree')), h.Class(styles.tree), h.AriaLabel('Branches')],
    (model.tree?.nodes ?? []).map(node => {
      const current = node.thread.id === model.threadId
      return h.li(
        [
          h.Class(styles.node),
          h.DataAttribute('thread', node.thread.id),
          h.DataAttribute('archived', node.thread.archivedAt === null ? 'false' : 'true'),
          h.AriaCurrent(current ? 'true' : 'false'),
          h.Style({ paddingLeft: `${node.depth * 16}px` }),
        ],
        [
          h.button(
            [
              h.Class(styles.open),
              h.Type('button'),
              h.Title(node.thread.title),
              h.OnClick(Message.Opened({ threadId: node.thread.id, title: node.thread.title, runId: null })),
            ],
            [h.span([h.Class(truncate)], [node.thread.title]), h.span([h.Class(styles.kind)], [kindLabel(node)])],
          ),
          h.span([h.Class(styles.count)], [`${node.messages}`]),
          ...(current
            ? []
            : [
                Button.view(
                  {
                    label: 'Compare',
                    style: GhostStyle,
                    disabled: model.busy,
                    onClick: Message.Compared({ otherId: node.thread.id }),
                    attributes: { button: [h.Title(`Compare with ${node.thread.title}`)] },
                  },
                  h,
                ),
              ]),
        ],
      )
    }),
  )

const actionsView = (model: Model, h: HtmlBuilder<Message>) =>
  h.div(
    [h.Id(scopedId('branch-actions')), h.Class(styles.actions)],
    [
      h.div(
        [],
        [
          Button.view(
            {
              label: 'Branch from here',
              style: GhostStyle,
              disabled: model.busy,
              onClick: Message.Forked(),
              attributes: { button: [h.Id(scopedId('branch-fork'))] },
            },
            h,
          ),
        ],
      ),
      h.div(
        [h.Id(scopedId('handoff-form')), h.Class(styles.handoff)],
        [
          h.select(
            [
              h.Id(scopedId('handoff-agent')),
              h.Class(styles.select),
              h.AriaLabel('Hand off to'),
              h.Value(model.agent),
              h.OnChange(value => Message.ChoseAgent({ agent: value })),
            ],
            model.agents.map(agent => h.option([h.Value(agent), h.Selected(agent === model.agent)], [agent])),
          ),
          h.select(
            [
              h.Id(scopedId('handoff-mode')),
              h.Class(styles.select),
              h.AriaLabel('Handoff mode'),
              h.Value(model.mode),
              h.OnChange(value => Message.ChoseMode({ mode: value === 'continue' ? 'continue' : 'summarize' })),
            ],
            [
              h.option([h.Value('summarize'), h.Selected(model.mode === 'summarize')], ['New thread']),
              h.option([h.Value('continue'), h.Selected(model.mode === 'continue')], ['This thread']),
            ],
          ),
          Button.view(
            {
              label: 'Hand off',
              style: SolidStyle,
              disabled: model.busy || model.agent === '',
              onClick: Message.HandedOff(),
              attributes: { button: [h.Id(scopedId('handoff-submit'))] },
            },
            h,
          ),
        ],
      ),
    ],
  )

const view = defineView<Model, Message, Inputs>((model, inputs, h) => {
  if (inputs.threadId === '') return h.span([], [])
  const open = model.open && model.threadId === inputs.threadId
  return h.div(
    [h.Class(styles.anchor)],
    [
      branchesButton(model, inputs.threadId, h),
      ...(open
        ? [
            h.div(
              [
                h.Id(scopedId('branches-sheet')),
                h.Class(classes(styles.panel, phoneTargets)),
                h.Role('dialog'),
                h.AriaLabel('Branches'),
                h.OnKeyDownPreventDefault(key => (key === 'Escape' ? Option.some(Message.Closed()) : Option.none())),
              ],
              [
                h.div(
                  [h.Class(styles.head)],
                  [
                    h.h2([h.Class(styles.heading)], [`Branches · ${model.tree?.nodes.length ?? 0}`]),
                    Button.view(
                      {
                        label: 'Close',
                        icon: icon('close', h, 'xs'),
                        style: IconStyle,
                        onClick: Message.Closed(),
                        attributes: { button: [h.Id(scopedId('branches-close'))] },
                      },
                      h,
                    ),
                  ],
                ),
                model.diff === null ? treeView(model, h) : diffView(model.diff, h),
                actionsView(model, h),
                ...(model.error === '' ? [] : [h.p([h.Id(scopedId('branches-error')), h.Class(inlineError), h.Role('alert')], [model.error])]),
              ],
            ),
          ]
        : []),
    ],
  )
})

export const body: Bundle.Body<Model, Message, void, ThreadBranchesOut, KernelClient, Inputs> = { update, view }

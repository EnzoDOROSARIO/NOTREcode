import { Command, Component, type Subscription, UiSchema, type View } from '@effect/ui'
import type { Html } from '@effect/ui/html'
import { Layer, Schema } from 'effect'
import { classes, phoneTargets, srOnly, truncate } from '../../design/common.ts'
import { css } from '../../design/css.ts'
import { scopedId } from '../../id-scope.ts'
import type { KernelClient } from '../../kernel-client.ts'
import { threadHeaderChannels } from '../../views/thread-header-facts.ts'
import { HoldsMessage, HoldsModel, HoldsPart } from './holds-part.ts'
import { ReviewCardMessage, ReviewCardModel, ReviewCardPart } from './review-card-part.ts'
import { RunControlMessage, RunControlModel, RunControlPart } from './run-control-part.ts'
import { ThreadRegions, type ThreadRegionName } from './thread-regions.ts'
import { openThread, pendingCall, type ThreadViewOut, ThreadViewMessage, ThreadViewModel, ThreadViewPart, type ThreadViewStep } from './thread-view-part.ts'
import { WakeMenuMessage, WakeMenuModel, WakeMenuPart } from './wake-menu-part.ts'

/** Loaded with the first panel that draws it, as the islands were: the page's entry carries none of them. */
const GoalChip = Component.lazy('GoalChip', () => import('../../views/goal-chip-component.ts').then(module => module.GoalChip))
const ThreadBranches = Component.lazy('ThreadBranches', () => import('../../views/thread-branches-component.ts').then(module => module.ThreadBranches))
const ThreadContext = Component.lazy('ThreadContext', () => import('../../views/thread-context-component.ts').then(module => module.ThreadContext))

/**
 * One live thread as a part of the Effect UI shell (`plans/work/effect-ui-phase4.md` §6): its view, run, review, wake
 * menu and archive holds, composed in one Model the shell keeps per thread tab (keyed by the layout's panel id), so two tabs on two
 * threads stream, run and keep their drafts independently. The children's cross-talk (a started turn resets the run
 * control) stays inside this part; what the panel asks the shell for lands in `outbox` for one update.
 */

/** What a header child asks its panel for: open another thread and follow its run, or follow a run it started. */
const ThreadHeaderAsk = Schema.Union([
  Schema.TaggedStruct('OpenThread', { threadId: Schema.String, title: Schema.String, runId: Schema.NullOr(Schema.String) }),
  Schema.TaggedStruct('FollowRun', { runId: Schema.String }),
])
type ThreadHeaderAsk = typeof ThreadHeaderAsk.Type

/**
 * What a thread panel asks the shell for: show the thread this panel just created (its tab follows), open another
 * thread (a branch, a fork, a handoff) following that thread's run, or open a draft a message was shared as.
 */
export const ThreadPanelOut = Schema.Union([
  Schema.TaggedStruct('Created', { threadId: Schema.String, title: Schema.String }),
  Schema.TaggedStruct('Open', { threadId: Schema.String, title: Schema.String, runId: Schema.String }),
  Schema.TaggedStruct('OpenDraft', { draftId: Schema.String, title: Schema.String }),
  Schema.TaggedStruct('PaletteAsked', {}),
])
export type ThreadPanelOut = typeof ThreadPanelOut.Type

export const ThreadPanelModel = Schema.Struct({
  /** What the last update asked the shell for; the next update clears it. */
  outbox: Schema.NullOr(ThreadPanelOut),
  runControl: RunControlModel,
  reviewCard: ReviewCardModel,
  wakeMenu: WakeMenuModel,
  holds: HoldsModel,
  threadView: ThreadViewModel,
})
export type ThreadPanelModel = typeof ThreadPanelModel.Type

/** The wrapper tags are the Foldkit panel's, so the shell's page commands build the same messages. */
export const ThreadPanelMessage = UiSchema.TaggedEnum({
  HeaderAsked: { ask: ThreadHeaderAsk },
  GotRunControlMessage: { message: RunControlMessage },
  GotReviewCardMessage: { message: ReviewCardMessage },
  GotWakeMenuMessage: { message: WakeMenuMessage },
  GotHoldsMessage: { message: HoldsMessage },
  GotThreadViewMessage: { message: ThreadViewMessage },
})
export type ThreadPanelMessage = typeof ThreadPanelMessage.Type

/** What every thread panel's Commands need: the page's connection. */
const layer = Layer.mergeAll(ThreadViewPart.layer, RunControlPart.layer, ReviewCardPart.layer, WakeMenuPart.layer)

interface ThreadPanelStep {
  readonly model: ThreadPanelModel
  readonly commands: ReadonlyArray<Command.Command<ThreadPanelMessage, Layer.Success<typeof layer>>>
}

const fromRunControl = (message: RunControlMessage) => ThreadPanelMessage.GotRunControlMessage({ message })
const fromReviewCard = (message: ReviewCardMessage) => ThreadPanelMessage.GotReviewCardMessage({ message })
const fromWakeMenu = (message: WakeMenuMessage) => ThreadPanelMessage.GotWakeMenuMessage({ message })
const fromThreadView = (message: ThreadViewMessage) => ThreadPanelMessage.GotThreadViewMessage({ message })
const headerAsked = (ask: ThreadHeaderAsk) => ThreadPanelMessage.HeaderAsked({ ask })

const wrapped = <A, R, B>(commands: ReadonlyArray<Command.Command<A, R>>, wrap: (message: A) => B): ReadonlyArray<Command.Command<B, R>> =>
  commands.map(command => Command.map(command, wrap))

const init = (): ThreadPanelStep => {
  const opened = ThreadViewPart.init()
  return {
    model: {
      outbox: null,
      runControl: RunControlPart.init(''),
      reviewCard: ReviewCardPart.init(''),
      wakeMenu: WakeMenuPart.initial,
      holds: HoldsPart.initial,
      threadView: opened.model,
    },
    commands: wrapped(opened.commands, fromThreadView),
  }
}

/** The thread view's news, as the Foldkit panel's `onOut` read it: the shell's outbox, or the run control's reset. */
const onThreadViewOut = (model: ThreadPanelModel, out: ThreadViewOut): ThreadPanelModel => {
  switch (out._tag) {
    case 'ThreadCreated':
      return { ...model, outbox: { _tag: 'Created', threadId: out.threadId, title: model.threadView.title } }
    case 'OpenDraft':
      return { ...model, outbox: { _tag: 'OpenDraft', draftId: out.draftId, title: out.title } }
    case 'PaletteAsked':
      return { ...model, outbox: { _tag: 'PaletteAsked' } }
    case 'StartedRun':
      return { ...model, runControl: RunControlPart.init(out.runId), reviewCard: ReviewCardPart.forThread(model.reviewCard, model.threadView.threadId) }
  }
}

const threadViewStepped = (model: ThreadPanelModel, step: ThreadViewStep): ThreadPanelStep => {
  const next = { ...model, threadView: step.model }
  return { model: step.out === undefined ? next : onThreadViewOut(next, step.out), commands: wrapped(step.commands, fromThreadView) }
}

const update = (current: ThreadPanelModel, message: ThreadPanelMessage): ThreadPanelStep => {
  const model: ThreadPanelModel = { ...current, outbox: null }
  switch (message._tag) {
    // A header child opened a thread (the shell retargets this tab) or started a turn (the header follows its run).
    case 'HeaderAsked':
      return message.ask._tag === 'OpenThread'
        ? {
            model: { ...model, outbox: { _tag: 'Open', threadId: message.ask.threadId, title: message.ask.title, runId: message.ask.runId ?? '' } },
            commands: [],
          }
        : { model: { ...model, runControl: RunControlPart.init(message.ask.runId) }, commands: [] }
    case 'GotRunControlMessage': {
      const step = RunControlPart.update(model.runControl, message.message)
      return { model: { ...model, runControl: step.model }, commands: wrapped(step.commands, fromRunControl) }
    }
    case 'GotReviewCardMessage': {
      const step = ReviewCardPart.update(model.reviewCard, message.message)
      return { model: { ...model, reviewCard: step.model }, commands: wrapped(step.commands, fromReviewCard) }
    }
    case 'GotWakeMenuMessage': {
      const step = WakeMenuPart.update(model.wakeMenu, message.message)
      return { model: { ...model, wakeMenu: step.model }, commands: wrapped(step.commands, fromWakeMenu) }
    }
    case 'GotHoldsMessage':
      return { model: { ...model, holds: HoldsPart.update(message.message) }, commands: [] }
    case 'GotThreadViewMessage':
      return threadViewStepped(model, ThreadViewPart.update(model.threadView, message.message))
  }
}

/** `prefix` keeps two panels' keys apart in one shell instance: the shell passes the panel id. */
const subscriptions = <M>(
  model: ThreadPanelModel,
  wrap: (message: ThreadPanelMessage) => M,
  prefix = '',
): ReadonlyArray<Subscription.Subscription<M, KernelClient>> => [
  ...RunControlPart.subscriptions(model.runControl, message => wrap(fromRunControl(message)), prefix),
  ...ReviewCardPart.subscriptions(model.reviewCard, message => wrap(fromReviewCard(message)), prefix),
  ...ThreadViewPart.subscriptions(model.threadView, message => wrap(fromThreadView(message)), prefix),
]

/**
 * The panel shown for another thread, from its current state: a fresh view of `threadId` that keeps who this page
 * is, with the thread's picked agent (else the default) and, for a handoff, the run to follow.
 */
export const showThread = (
  model: ThreadPanelModel,
  thread: {
    readonly threadId: string
    readonly title: string
    readonly choice: { readonly id: string; readonly model: string } | undefined
    readonly runId: string
  },
): ThreadPanelModel => ({
  ...model,
  threadView: openThread(model.threadView, thread.threadId, thread.title, thread.choice),
  runControl: RunControlPart.init(thread.runId),
  reviewCard: ReviewCardPart.init(thread.threadId),
  wakeMenu: WakeMenuPart.initial,
  holds: HoldsPart.initial,
})

/** A finished run says nothing; the rest show in the header. */
const runStateWords = new Map([
  ['queued', 'Starting'],
  ['running', 'Running'],
  ['waitingApproval', 'Needs approval'],
  ['paused', 'Paused'],
  ['failed', 'Failed'],
  ['cancelled', 'Stopped'],
])

const activeRunStates = ['queued', 'running', 'waitingApproval', 'waiting', 'paused']

/** Whether the panel's run is live: the palette and the wake menu offer what only a live run can do. */
const runActive = (model: ThreadPanelModel): boolean => activeRunStates.includes(model.runControl.state)

const runDotBase = { flex: 'none', width: '7px', height: '7px', borderRadius: 'round' } as const

const runDots = {
  idle: css.class(runDotBase, { backgroundColor: 'fg-subtle' }),
  running: css.class(runDotBase, { backgroundColor: 'accent', animation: 'pulse 1.4s ease-in-out infinite' }),
  waitingApproval: css.class(runDotBase, { backgroundColor: 'warning' }),
  failed: css.class(runDotBase, { backgroundColor: 'danger' }),
}

const runDot = (state: string): string => {
  if (state === 'running' || state === 'queued') return runDots.running
  if (state === 'waitingApproval') return runDots.waitingApproval
  if (state === 'failed') return runDots.failed
  return runDots.idle
}

const columnBase = {
  boxSizing: 'border-box',
  width: '100%',
  maxWidth: '768px',
  marginBlock: 0,
  marginInline: 'auto',
  paddingInline: 3,
  phone: { paddingInline: 2 },
} as const

const styles = {
  panel: css.class({ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }),
  // A phone cannot hold the drawer button, the title and the panel's controls on one line: the first row is the
  // button and the title, the second the controls, so neither the title nor the model chip is squeezed to a stub
  // (QA 2026-11-28 item 4). The controls keep their 44 px targets, and a phone's header is two rows tall.
  header: css.class({
    display: 'flex',
    flex: 'none',
    alignItems: 'center',
    gap: 1,
    minHeight: '44px',
    paddingBlock: 0,
    paddingInline: 2,
    // The header's items are its own flex children (`thread-regions.ts`), and a wrapper with no box takes no margin: the
    // auto margin that holds a row's end where the design puts it sits on the box that ends the row's first group. On a
    // wide screen the chip group does (its host and the meter's root are `display: contents`, the meter is the box); on a
    // phone the controls do, and the commands control carries it.
    wide: {
      '& > [data-ui-region] > [data-ui-item="core:context"] > * > *': { marginRight: 'auto' },
      '& > [data-ui-region] > [data-ui-item="core:context"] [aria-label="Context window"]': { marginRight: 'auto' },
    },
    phone: {
      minHeight: '52px',
      paddingInline: 1,
      flexWrap: 'wrap',
      rowGap: 0.5,
      '& > [data-ui-region] > [data-ui-item="core:commands"] > *': { marginLeft: 'auto' },
    },
  }),
  // The tab names the thread on a wide screen; a phone shows one panel and no strip, so the title is drawn there only.
  title: css.class({
    flex: 1,
    minWidth: 0,
    margin: 0,
    fontSize: 'base',
    fontWeight: 'semibold',
    wide: { position: 'absolute', width: '1px', height: '1px', overflow: 'hidden', clipPath: 'inset(50%)', whiteSpace: 'nowrap' },
    // A phone's first row is the lead control and the title: the title's basis keeps the panel's controls off it, so they
    // start the second row even when a short title would leave room for the model chip (QA 2026-11-28 item 4).
    phone: { minWidth: '96px', flexBasis: '60%' },
  }),
  runState: css.class({ display: 'inline-flex', flex: 'none', alignItems: 'center', gap: 0.75, color: 'fg-muted', fontSize: 'xs', whiteSpace: 'nowrap' }),
  // A phone header has no room for the words: the dot carries the state, the words stay for screen readers.
  runWords: css.class({ phone: { position: 'absolute', width: '1px', height: '1px', overflow: 'hidden', clipPath: 'inset(50%)' } }),
  scroll: css.class({
    display: 'flex',
    flex: 1,
    flexDirection: 'column-reverse',
    minHeight: 0,
    overflowY: 'auto',
    overscrollBehavior: 'contain',
    // Short content sits at the top through an auto margin, not `justify-content: flex-end`: that one sends a long
    // timeline's overflow past the bottom edge, where it cannot be scrolled to (the approval card ended under the composer).
    '& > :first-child': { marginBottom: 'auto' },
    // The empty page: the checklist shrinks and scrolls from its top, so the composer under it stays on the first screen.
    '[data-thread-empty="true"] &': { flex: '0 1 auto', flexDirection: 'column', marginTop: 'auto' },
  }),
  timelineColumn: css.class(columnBase, { paddingTop: 2, paddingBottom: 2, phone: { paddingTop: 2, paddingBottom: 1.5 } }),
  composerColumn: css.class(columnBase, {
    flex: 'none',
    paddingTop: 0,
    $raw: { paddingBottom: 'max(16px, env(safe-area-inset-bottom))' },
    phone: { paddingBottom: 1.5 },
    '[data-thread-empty="true"] &': { marginBottom: 'auto', $raw: { paddingBottom: '12dvh' } },
  }),
  /** A header child's host passes the box on: the child's root is the header row's item, not the host. */
  host: css.class({ display: 'contents' }),
}

/** What the shell draws into a panel: its own chrome (sidebar toggle, model chip, palette, budgets) and plugin slots. */
interface ThreadPanelInputs<M, RS = never> {
  readonly lead: () => View.Content<M, RS>
  readonly chip: () => View.Content<M, RS>
  readonly budget: () => View.Content<M, RS> | null
  readonly headerSlot: () => View.Content<M, RS> | null
  readonly commands: () => View.Content<M, RS>
  /** The first-run checklist, on the empty page only. */
  readonly onboarding: () => View.Content<M, RS> | null
  /** The threads to resume, on a phone's empty page only. */
  readonly landing: () => View.Content<M, RS> | null
  /** The drafts plugin is on: messages offer "Share as draft". */
  readonly shareDraft: boolean
  /** No first-run card on screen: the empty thread's starter tasks may show (VISION §2.13 and §2.14). */
  readonly showStarters: boolean
  readonly accessories: () => View.Content<M, RS> | null
  /**
   * One of the panel's regions (`thread-regions.ts`), filled with the panel's own content as core items: the shell
   * settles the slot, so a plugin reorders, extends or replaces any of the three from `ui.contributions`.
   */
  readonly region: (
    name: ThreadRegionName,
    core: Readonly<Record<string, () => View.Content<M, RS | KernelClient> | null>>,
  ) => View.Content<M, RS | KernelClient>
  /** The layout's panel id: every child's facts travel on this tab's own channels. */
  readonly panel: string
  readonly wrap: (message: ThreadPanelMessage) => M
}

/** The context meter in the header and plan mode above the composer: approving a plan starts the turn the header follows. */
const contextView = <M>(
  h: Html.H<M>,
  inputs: { readonly panel: string; readonly part: 'header' | 'composer'; readonly wrap: (message: ThreadPanelMessage) => M },
) =>
  (inputs.part === 'header' ? h.span : h.div)
    .key(`context:${inputs.part}:${inputs.panel}`)
    .class(styles.host)
    .attr('data-context-island', inputs.part)
    .children(
      ThreadContext(h, {
        key: `context:${inputs.part}:${inputs.panel}`,
        props: { panel: inputs.panel, part: inputs.part },
        onEmit: event => inputs.wrap(headerAsked({ _tag: 'FollowRun', runId: event.runId })),
      }),
    )

const headerView = <M, RS>(h: Html.H<M>, model: ThreadPanelModel, inputs: ThreadPanelInputs<M, RS>) => {
  const { threadView, runControl } = model
  const words = runStateWords.get(runControl.state)
  threadHeaderChannels.of(inputs.panel).publish({
    scope: scopedId('').replace(/^--/u, ''),
    threadId: threadView.threadId,
    runId: runControl.runId,
    runActive: runActive(model),
  })
  return h.header.class(classes(styles.header, phoneTargets)).children(
    inputs.region(ThreadRegions.header, {
      'core:lead': () => inputs.lead(),
      'core:title': () =>
        h.h1
          .attr('id', scopedId('thread-title'))
          .class(classes(styles.title, truncate))
          .children(threadView.threadId === '' ? '' : threadView.title),
      'core:model': () => inputs.chip(),
      'core:context': () => contextView(h, { panel: inputs.panel, part: 'header', wrap: inputs.wrap }),
      'core:budget': () => inputs.budget(),
      'core:goal': () =>
        h.span
          .key(`goal-chip:${inputs.panel}`)
          .class(styles.host)
          .attr('data-goal-chip-island', '')
          .children(GoalChip(h, { key: `goal-chip:${inputs.panel}`, props: { panel: inputs.panel } })),
      'core:actions': () => inputs.headerSlot(),
      'core:branches': () =>
        h.span
          .key(`branches:${inputs.panel}`)
          .class(styles.host)
          .attr('data-branches-island', '')
          .children(
            ThreadBranches(h, {
              key: `branches:${inputs.panel}`,
              props: { panel: inputs.panel },
              onEmit: event => inputs.wrap(headerAsked({ _tag: 'OpenThread', threadId: event.threadId, title: event.title, runId: event.runId })),
            }),
          ),
      'core:wake': () =>
        WakeMenuPart.view(h, model.wakeMenu, {
          threadId: threadView.threadId,
          runId: runControl.runId,
          runActive: runActive(model),
          panel: inputs.panel,
          wrap: message => inputs.wrap(fromWakeMenu(message)),
        }),
      'core:commands': () => inputs.commands(),
      'core:run-state': () =>
        h.span
          .attr('id', scopedId('run-state'))
          .class(styles.runState)
          .attr('data-state', runControl.state)
          .attr('aria-live', 'polite')
          .children(
            ...(words === undefined
              ? [h.span.class(srOnly).children(runControl.state)]
              : [h.span.class(runDot(runControl.state)), h.span.class(styles.runWords).children(words)]),
          ),
    }),
  )
}

const view = <M, RS = never>(h: Html.H<M>, model: ThreadPanelModel, inputs: ThreadPanelInputs<M, RS>) => {
  const toThreadView = (message: ThreadViewMessage) => inputs.wrap(fromThreadView(message))
  return h.div
    .class(styles.panel)
    .attr('data-thread-panel', model.threadView.threadId)
    .attr('data-thread-empty', model.threadView.threadId === '' ? 'true' : 'false')
    .children(
      headerView(h, model, inputs),
      h.div.class(styles.scroll).children(
        h.div.class(styles.timelineColumn).children(
          inputs.region(ThreadRegions.body, {
            'core:landing': () => inputs.landing(),
            'core:onboarding': () => inputs.onboarding(),
            'core:timeline': () =>
              ThreadViewPart.view(h, model.threadView, { part: 'timeline', shareDraft: inputs.shareDraft, panel: inputs.panel, wrap: toThreadView }),
            'core:run-control': () =>
              RunControlPart.view(h, model.runControl, {
                call: pendingCall(model.threadView),
                panel: inputs.panel,
                wrap: message => inputs.wrap(fromRunControl(message)),
              }),
            'core:review': () => ReviewCardPart.view(h, model.reviewCard, { panel: inputs.panel, wrap: message => inputs.wrap(fromReviewCard(message)) }),
            'core:holds': () =>
              HoldsPart.view(h, model.holds, {
                threadId: model.threadView.threadId,
                panel: inputs.panel,
                wrap: message => inputs.wrap(ThreadPanelMessage.GotHoldsMessage({ message })),
              }),
          }),
        ),
      ),
      h.div.class(styles.composerColumn).children(
        inputs.region(ThreadRegions.composer, {
          'core:plan': () => contextView(h, { panel: inputs.panel, part: 'composer', wrap: inputs.wrap }),
          'core:composer': () =>
            ThreadViewPart.view(h, model.threadView, {
              part: 'composer',
              accessories: inputs.accessories,
              showStarters: inputs.showStarters,
              panel: inputs.panel,
              wrap: toThreadView,
            }),
        }),
      ),
    )
}

/** The thread panel part: what the shell root calls for each thread tab, keyed by the layout's panel id. */
export class ThreadPanelPart {
  static readonly layer = layer
  static readonly init = init
  static readonly update = update
  static readonly subscriptions = subscriptions
  static readonly view = view
}

import { Schema } from 'effect'
import type { Html, HtmlBuilder } from 'foldkit/html'
import { defineView } from 'foldkit/submodel'
import { Bundle } from 'foldkit-bundle'
import { classes, phoneTargets, srOnly, truncate } from './design/common.ts'
import { css } from './design/css.ts'
import { ReviewCard, reviewCardFor, reviewCardInitial } from './views/review-card.ts'
import { RunControl, runControlInitial } from './views/run-control.ts'
import { ThreadBranches } from './views/thread-branches.ts'
import { ThreadContext, threadContextFor, threadContextInitial } from './views/thread-context.ts'
import { openThread, pendingCall, ThreadView } from './views/thread-view.ts'
import { WakeMenu, wakeMenuInitial } from './views/wake-menu.ts'
import { threadHeaderChannels } from './views/thread-header-facts.ts'
import { goalChipHost, ThreadHeaderAsk } from './views/thread-header-islands.ts'
import { scopedId } from './id-scope.ts'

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

/**
 * One live thread: its view, run, review, goal, context, wake menu and branches, together. The shell places it once per
 * thread tab (`Bundle.withEach`, keyed by the layout's panel id), so two tabs on two threads stream, run and keep their
 * drafts independently. The children's cross-talk (a started turn resets the run card) stays inside the panel.
 */
const Composed = Bundle.compose({ outbox: Schema.NullOr(ThreadPanelOut) }).pipe(
  Bundle.withMessages({ HeaderAsked: { ask: ThreadHeaderAsk } }),
  Bundle.withChild('runControl', RunControl, { memo: false }),
  Bundle.withChild('reviewCard', ReviewCard, { memo: false }),
  Bundle.withChild('wakeMenu', WakeMenu, { memo: false }),
  Bundle.withChild('threadContext', ThreadContext, {
    memo: false,
    // Approving a plan starts the build turn: the header follows it like a turn the composer started.
    onOut: out => model => ({ model: { ...model, runControl: runControlInitial(out.runId) } }),
  }),
  Bundle.withChild('threadView', ThreadView, {
    memo: false,
    onOut: out => model => {
      if (out._tag === 'ThreadCreated') return { model: { ...model, outbox: { _tag: 'Created', threadId: out.threadId, title: model.threadView.title } } }
      if (out._tag === 'OpenDraft') return { model: { ...model, outbox: { _tag: 'OpenDraft', draftId: out.draftId, title: out.title } } }
      if (out._tag === 'PaletteAsked') return { model: { ...model, outbox: { _tag: 'PaletteAsked' } } }
      const threadId = model.threadView.threadId
      return {
        model: {
          ...model,
          runControl: runControlInitial(out.runId),
          reviewCard: reviewCardFor(model.reviewCard, threadId),
          threadContext: threadContextFor(model.threadContext, threadId),
        },
      }
    },
  }),
  Bundle.withChild('threadBranches', ThreadBranches, {
    memo: false,
    onOut: out => model => ({ model: { ...model, outbox: { _tag: 'Open', threadId: out.threadId, title: out.title, runId: out.runId ?? '' } } }),
  }),
)

type Model = typeof Composed.Model.Type
type Message = typeof Composed.Message.Type
const { children, placements } = Composed

/**
 * The panel shown for another thread, from its current state: a fresh view of `threadId` that keeps who this page
 * is, with the thread's picked agent (else the default) and, for a handoff, the run to follow.
 */
export const showThread = (
  model: Model,
  thread: {
    readonly threadId: string
    readonly title: string
    readonly choice: { readonly id: string; readonly model: string } | undefined
    readonly runId: string
  },
): Model => ({
  ...model,
  threadView: openThread(model.threadView, thread.threadId, thread.title, thread.choice),
  runControl: runControlInitial(thread.runId),
  reviewCard: reviewCardInitial(thread.threadId),
  wakeMenu: wakeMenuInitial,
  threadContext: threadContextInitial(thread.threadId),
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
const runActive = (model: Model): boolean => activeRunStates.includes(model.runControl.state)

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
    phone: { minHeight: '52px', paddingInline: 1, flexWrap: 'wrap', rowGap: 0.5 },
  }),
  // The tab names the thread on a wide screen; a phone shows one panel and no strip, so the title is drawn there only.
  title: css.class({
    flex: 1,
    minWidth: 0,
    margin: 0,
    fontSize: 'base',
    fontWeight: 'semibold',
    wide: { position: 'absolute', width: '1px', height: '1px', overflow: 'hidden', clipPath: 'inset(50%)', whiteSpace: 'nowrap' },
    phone: { minWidth: '96px' },
  }),
  // On a phone the controls take the whole second row, so they never compete with the title for width.
  meta: css.class({
    display: 'flex',
    flex: '1 1 auto',
    minWidth: 0,
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 0.5,
    phone: { flex: '1 0 100%' },
  }),
  // On a wide screen the model chip and the context meter lead the row; the panel's actions sit at its end.
  chips: css.class({ display: 'flex', alignItems: 'center', gap: 0.5, minWidth: 0, wide: { marginRight: 'auto' }, phone: { marginRight: 'auto' } }),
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
}

/** What the shell draws into a panel: its own chrome (sidebar toggle, model chip, palette, budgets) and plugin slots. */
interface Inputs {
  // Functions, not drawn Html: Foldkit scopes a top-level view input function to the shell's boundary, so what it
  // draws sends the shell's Messages.
  readonly lead: () => Html
  readonly chip: () => Html
  readonly budget: () => Html | null
  readonly headerSlot: () => Html | null
  readonly commands: () => Html
  /** The first-run checklist, on the empty page only. */
  readonly onboarding: () => Html | null
  /** The threads to resume, on a phone's empty page only. */
  readonly landing: () => Html | null
  /** The drafts plugin is on: messages offer "Share as draft". */
  readonly shareDraft: boolean
  /** No first-run card on screen: the empty thread's starter tasks may show (VISION §2.13 and §2.14). */
  readonly showStarters: boolean
  readonly accessories: () => Html | null
  /** The layout's panel id: the composer's facts travel on this tab's own channel (`views/composer-facts.ts`). */
  readonly panel: string
}

const threadPart = children.threadView.viewIn('thread-timeline')
const composerPart = children.threadView.viewIn('thread-composer')
const contextMeterPart = children.threadContext.viewIn('context-meter')
const planModePart = children.threadContext.viewIn('plan-mode')

const headerView = (model: Model, inputs: Inputs, h: HtmlBuilder<Message>): Html => {
  const { threadView, runControl } = model
  const words = runStateWords.get(runControl.state)
  threadHeaderChannels.of(inputs.panel).publish({
    scope: scopedId('').replace(/^--/u, ''),
    threadId: threadView.threadId,
    runId: runControl.runId,
    runActive: runActive(model),
  })
  return h.header(
    [h.Class(classes(styles.header, phoneTargets))],
    [
      inputs.lead(),
      h.h1([h.Id(scopedId('thread-title')), h.Class(classes(styles.title, truncate))], [threadView.threadId === '' ? '' : threadView.title]),
      h.div(
        [h.Class(styles.meta)],
        [
          h.div([h.Class(styles.chips)], [inputs.chip(), contextMeterPart(model, h, { part: 'header' })]),
          inputs.budget(),
          goalChipHost({ panel: inputs.panel, h, toMessage: ask => Composed.Message.HeaderAsked({ ask }) }),
          inputs.headerSlot(),
          children.threadBranches.view(model, h, { threadId: threadView.threadId }),
          children.wakeMenu.view(model, h, { threadId: threadView.threadId, runId: runControl.runId, runActive: runActive(model), panel: inputs.panel }),
          inputs.commands(),
          h.span(
            [h.Id(scopedId('run-state')), h.Class(styles.runState), h.DataAttribute('state', runControl.state), h.AriaLive('polite')],
            words === undefined
              ? [h.span([h.Class(srOnly)], [runControl.state])]
              : [h.span([h.Class(runDot(runControl.state))], []), h.span([h.Class(styles.runWords)], [words])],
          ),
        ],
      ),
    ],
  )
}

const view = defineView<Model, Message, Inputs>((model, inputs, h) =>
  h.div(
    [
      h.Class(styles.panel),
      h.DataAttribute('thread-panel', model.threadView.threadId),
      h.DataAttribute('thread-empty', model.threadView.threadId === '' ? 'true' : 'false'),
    ],
    [
      headerView(model, inputs, h),
      h.div(
        [h.Class(styles.scroll)],
        [
          h.div(
            [h.Class(styles.timelineColumn)],
            [
              inputs.landing(),
              inputs.onboarding(),
              threadPart(model, h, { part: 'timeline', shareDraft: inputs.shareDraft, panel: inputs.panel }),
              children.runControl.view(model, h, { call: pendingCall(model.threadView), panel: inputs.panel }),
              children.reviewCard.view(model, h, { panel: inputs.panel }),
            ],
          ),
        ],
      ),
      h.div(
        [h.Class(styles.composerColumn)],
        [
          planModePart(model, h, { part: 'composer' }),
          composerPart(model, h, { part: 'composer', accessories: inputs.accessories, showStarters: inputs.showStarters, panel: inputs.panel }),
        ],
      ),
    ],
  ),
)

// A header island opened a thread (the shell retargets this tab) or started a turn (the header follows its run).
const routed = placements.update((model, message) =>
  message.ask._tag === 'OpenThread'
    ? { model: { ...model, outbox: { _tag: 'Open', threadId: message.ask.threadId, title: message.ask.title, runId: message.ask.runId ?? '' } } }
    : { model: { ...model, runControl: runControlInitial(message.ask.runId) } },
)

/** The thread panel as one Bundle: the composed children, their Subscriptions, and what it asks the shell for. */
export const ThreadPanel = Bundle.make('ThreadPanel', {
  Model: Composed.Model,
  Message: Composed.Message,
  init: () => placements.initial({ outbox: null }),
  update: (model: Model, message: Message) => {
    const next = routed(model, message)
    const out = next.model.outbox
    return out === null ? next : { ...next, model: { ...next.model, outbox: null }, outMessage: out }
  },
  subscriptions: () => placements.subscriptions(),
  view,
})

export const ThreadPanelMessage = Composed.Message
export type ThreadPanelModel = Model

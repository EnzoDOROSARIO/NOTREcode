import { AgentInfo, agentInterrupt, agentsList } from '@maocode/agent-loop/contracts'
import { ModelInfo, modelsList } from '@maocode/models/contracts'
import { budgetsResume } from '@maocode/budgets/contracts'
import { reviewsAccept, reviewsReject } from '@maocode/reviews/contracts'
import { runsApprove, runsReject } from '@maocode/runs/contracts'
import { ThreadSearchHit, threadsSearch } from '@maocode/threads/contracts'
import { toolsList } from '@maocode/mcp/contracts'
import * as UiDialog from '@foldkit/ui/dialog'
import { Duration, Effect, Match, Option, Schema, Stream } from 'effect'
import { Command, Subscription } from 'foldkit'
import * as Dom from 'foldkit/dom'
import type { Document, Html, HtmlBuilder } from 'foldkit/html'
import { Bundle } from 'foldkit-bundle'
import { Bundles, Button, Dialog, Recipes, Tabs } from 'foldkit-mixins-ui'
import { Module, Surface } from 'foldkit-surface'
import { classes, phoneTargets, settingsPanel, srOnly, truncate } from './design/common.ts'
import { css } from './design/css.ts'
import { describeError } from './errors.ts'
import { icon } from './icons.ts'
import { KernelClient } from './kernel-client.ts'
import { PaletteAction, paletteInitial, PaletteState, paletteView } from './views/palette.ts'
import { PaletteTool, PaletteTools, toolFormFor, ToolResult } from './views/palette-tools.ts'
import { Picker, pickerInitial, PickerState, pickerView } from './views/picker.ts'
import { ConfigView } from './views/config.ts'
import { Onboarding } from './views/onboarding.ts'
import { PluginManager } from './views/plugin-manager.ts'
import { Plugins } from './views/plugins.ts'
import { RunControl, runControlInitial } from './views/run-control.ts'
import { ReviewCard, reviewCardFor, reviewCardInitial } from './views/review-card.ts'
import { openWakeMenu, WakeMenu, wakeMenuInitial } from './views/wake-menu.ts'
import { ThreadList } from './views/thread-list.ts'
import { openThread, pendingCall, ThreadView } from './views/thread-view.ts'
import { Usage } from './views/usage.ts'
import { Traces } from './views/traces.ts'
import { budgetIndicator, Budgets } from './views/budgets.ts'
import { Backlog, boardLauncher, Message as BacklogMessage } from './views/backlog.ts'
import { GoalChip, goalChipFor, goalChipInitial } from './views/goal-chip.ts'
import { ThreadContext, threadContextFor, threadContextInitial } from './views/thread-context.ts'
import { ThreadBranches } from './views/thread-branches.ts'
import { ButtonStyles } from './ui/button.ts'
import { type Layout, LayoutStore, Message as LayoutMessage, orderContributions } from '@maocode/docklayout'
import type { Panel } from '@maocode/docklayout'
import { placeable } from './views/lazy-bundle.ts'
import { Panels, registry, shellKinds, threadHeaderSlot, threadOf } from './layout.ts'

/** The key the per-thread agent choices use for a thread that does not exist yet. */
const newThreadChoiceKey = 'new'

/**
 * The shell: the connection the page holds, the layout's own state, the command palette, and the UI contributions it
 * places. The picker and the palette are shell chrome, so their writes reach the placed views through the shell.
 */
const Shell = Bundle.compose({
  status: Schema.String,
  /** The thread drawer on a phone; the sidebar is always shown on a wide screen. */
  sidebarOpen: Schema.Boolean,
  settingsTab: Schema.String,
  /** The agent and model each thread runs with, chosen in the picker; absent means the installation default. */
  agentChoices: Schema.Record(Schema.String, Schema.Struct({ id: Schema.String, model: Schema.String })),
  palette: PaletteState,
  /** The kernel write a palette row asked for; a subscription runs it once and reports back. */
  paletteRequest: Schema.NullOr(PaletteAction),
  picker: PickerState,
  /**
   * The thread the panels should show, asked for by the update (a sidebar pick, a new or forked thread); a
   * subscription hands it to the layout once. `newTab` opens a tab beside the focused one instead of retargeting it.
   */
  threadPanelRequest: Schema.NullOr(Schema.Struct({ threadId: Schema.String, title: Schema.String, newTab: Schema.Boolean })),
})
  .pipe(
    Bundle.withMessages({
      ReceivedStatus: { status: Schema.String },
      ToggledSidebar: {},
      ClosedSidebar: {},
      OpenedSettings: {},
      ToggledPicker: {},
      ClosedPicker: {},
      PickerTyped: { value: Schema.String },
      PickerMoved: { key: Schema.String },
      PickerRan: { key: Schema.String },
      PickerCatalog: { agents: Schema.Array(AgentInfo), models: Schema.Array(ModelInfo) },
      PickerFailed: { message: Schema.String },
      OpenedPalette: {},
      ClosedPalette: {},
      PressedShortcut: {},
      DismissedOverlays: {},
      PaletteTyped: { value: Schema.String },
      PaletteMoved: { key: Schema.String },
      PaletteRan: { action: PaletteAction },
      PaletteFoundHits: { hits: Schema.Array(ThreadSearchHit) },
      PaletteAnswered: { state: Schema.String },
      PaletteFailed: { message: Schema.String },
      PaletteToolsLoaded: { tools: Schema.Array(PaletteTool) },
      PaletteToolEdited: { key: Schema.String, value: Schema.String },
      PaletteToolConfirmed: {},
      PaletteToolSubmitted: {},
      PaletteToolBack: {},
      PaletteToolAnswered: { result: ToolResult },
      MovedFocus: {},
      RequestedThreadPanel: { threadId: Schema.String, title: Schema.String, newTab: Schema.Boolean },
      FocusedThreadPanel: { threadId: Schema.String, title: Schema.String },
      ShowedThreadPanel: { threadId: Schema.String },
      LoadedPluginUi: { entries: Schema.Int },
    }),
    // Placement order is what an `onOut` may write: run control before the thread view, the thread view before the list.
    // `memo: false` on every child drawn inside a layout panel without view inputs: with a kept drawing, the review
    // card's clicks sometimes reached no update (line comment never opened, 2 runs in 13 under load; 0 in 33 without).
    // Likely the layout remounting the panel drops the kept drawing's message boundary.
    Bundle.withChild('runControl', RunControl),
    Bundle.withChild('reviewCard', ReviewCard, { memo: false }),
    Bundle.withChild('wakeMenu', WakeMenu),
    Bundle.withChild('goalChip', GoalChip, { memo: false }),
    Bundle.withChild('threadContext', ThreadContext, {
      memo: false,
      // Approving a plan starts the build turn: the header follows it like a turn the composer started.
      onOut: out => model => ({ model: { ...model, runControl: runControlInitial(out.runId) } }),
    }),
    Bundle.withChild('threadView', ThreadView, {
      memo: false,
      onOut: out => model => {
        if (out._tag === 'StartedRun')
          return {
            model: {
              ...model,
              runControl: runControlInitial(out.runId),
              reviewCard: reviewCardFor(model.reviewCard, model.threadView.threadId),
              goalChip: goalChipFor(model.goalChip, model.threadView.threadId),
              threadContext: threadContextFor(model.threadContext, model.threadView.threadId),
            },
          }
        const request = { threadId: out.threadId, title: model.threadView.title, newTab: false }
        const choice = model.agentChoices[newThreadChoiceKey]
        if (choice === undefined) return { model: { ...model, threadPanelRequest: request } }
        const { [newThreadChoiceKey]: _draft, ...rest } = model.agentChoices
        return { model: { ...model, threadPanelRequest: request, agentChoices: { ...rest, [out.threadId]: choice } } }
      },
    }),
    // A branch, a new fork or a handoff thread opens like a thread picked in the sidebar, following the handoff's run.
    Bundle.withChild('threadBranches', ThreadBranches, {
      // Spelled like the thread list's onOut: `openThreadFrom` takes the shell Model, which this placement is part of.
      onOut: out => model => ({
        model: {
          ...model,
          threadPanelRequest: { threadId: out.threadId, title: out.title, newTab: false },
          threadView: openThread(model.threadView, out.threadId, out.title, model.agentChoices[out.threadId]),
          runControl: runControlInitial(out.runId ?? ''),
          reviewCard: reviewCardInitial(out.threadId),
          wakeMenu: wakeMenuInitial,
          goalChip: goalChipInitial(out.threadId),
          threadContext: threadContextInitial(out.threadId),
        },
      }),
    }),
    Bundle.withChild('threadList', ThreadList, {
      onOut: out => model => {
        const threadId = out._tag === 'SelectedThread' ? out.threadId : ''
        const title = out._tag === 'SelectedThread' ? out.title : ''
        const { [newThreadChoiceKey]: _draft, ...choices } = model.agentChoices
        return {
          model: {
            ...model,
            threadPanelRequest: { threadId, title, newTab: out._tag === 'SelectedThread' && out.newTab },
            sidebarOpen: false,
            agentChoices: choices,
            threadView: openThread(model.threadView, threadId, title, threadId === '' ? undefined : choices[threadId]),
            runControl: runControlInitial(''),
            reviewCard: reviewCardInitial(threadId),
            wakeMenu: wakeMenuInitial,
            goalChip: goalChipInitial(threadId),
            threadContext: threadContextInitial(threadId),
          },
        }
      },
    }),
    // `pipe` types at most 20 steps: the settings bundles and the layout continue in a second one.
  )
  .pipe(
    Bundle.withChild('config', ConfigView),
    Bundle.withChild('pluginManager', PluginManager),
    Bundle.withChild('plugins', Plugins),
    Bundle.withChild('onboarding', Onboarding, { memo: false }),
    Bundle.withChild('usage', Usage),
    Bundle.withChild('traces', Traces, { memo: false }),
    Bundle.withChild('budgets', Budgets),
    Bundle.withChild('backlog', Backlog),
    Bundle.withChild('settings', Bundles.Dialog, { args: { id: 'settings' }, onOut: Bundle.ignore }),
    // The main area: panels (the thread, usage, traces, plugin kinds) in a layout the user splits, tabs and saves.
    Bundle.withServices<LayoutStore>(),
    Bundle.withChild('panels', placeable(Panels)),
    Bundle.withChild('settingsTabs', Bundles.Tabs, {
      args: { id: 'settings-tabs' },
      onOut: out => model => ({ model: { ...model, settingsTab: out.value } }),
    }),
  )
type Model = typeof Shell.Model.Type
type Message = typeof Shell.Message.Type

export const App = Surface.application({ Model: Shell.Model, Message: Shell.Message })

const ShellSurface = App.surface('Shell', {
  model: ({ model }) => ({
    status: model.status,
    sidebarOpen: model.sidebarOpen,
    settingsTab: model.settingsTab,
    agentChoices: model.agentChoices,
    palette: model.palette,
    paletteRequest: model.paletteRequest,
    picker: model.picker,
  }),
  messages: [
    Shell.Message.ReceivedStatus,
    Shell.Message.ToggledSidebar,
    Shell.Message.ClosedSidebar,
    Shell.Message.OpenedSettings,
    Shell.Message.ToggledPicker,
    Shell.Message.ClosedPicker,
    Shell.Message.PickerTyped,
    Shell.Message.PickerMoved,
    Shell.Message.PickerRan,
    Shell.Message.PickerCatalog,
    Shell.Message.PickerFailed,
    Shell.Message.OpenedPalette,
    Shell.Message.ClosedPalette,
    Shell.Message.PressedShortcut,
    Shell.Message.DismissedOverlays,
    Shell.Message.PaletteTyped,
    Shell.Message.PaletteMoved,
    Shell.Message.PaletteRan,
    Shell.Message.PaletteFoundHits,
    Shell.Message.PaletteAnswered,
    Shell.Message.PaletteFailed,
    Shell.Message.PaletteToolsLoaded,
    Shell.Message.PaletteToolEdited,
    Shell.Message.PaletteToolConfirmed,
    Shell.Message.PaletteToolSubmitted,
    Shell.Message.PaletteToolBack,
    Shell.Message.PaletteToolAnswered,
    Shell.Message.MovedFocus,
  ],
})
const RunControlSurface = App.surface('RunControl', {
  model: ({ model }) => ({ runControl: model.runControl }),
  messages: [Shell.Message.GotRunControlMessage],
})
const ReviewCardSurface = App.surface('ReviewCard', {
  model: ({ model }) => ({ reviewCard: model.reviewCard }),
  messages: [Shell.Message.GotReviewCardMessage],
})
const WakeMenuSurface = App.surface('WakeMenu', {
  model: ({ model }) => ({ wakeMenu: model.wakeMenu }),
  messages: [Shell.Message.GotWakeMenuMessage],
})
const ThreadContextSurface = App.surface('ThreadContext', {
  model: ({ model }) => ({ threadContext: model.threadContext }),
  messages: [Shell.Message.GotThreadContextMessage],
})
const ThreadBranchesSurface = App.surface('ThreadBranches', {
  model: ({ model }) => ({ threadBranches: model.threadBranches }),
  messages: [Shell.Message.GotThreadBranchesMessage],
})
const GoalChipSurface = App.surface('GoalChip', {
  model: ({ model }) => ({ goalChip: model.goalChip }),
  messages: [Shell.Message.GotGoalChipMessage],
})
const ThreadViewSurface = App.surface('ThreadView', {
  model: ({ model }) => ({ threadView: model.threadView }),
  messages: [Shell.Message.GotThreadViewMessage],
})
const ThreadListSurface = App.surface('ThreadList', {
  model: ({ model }) => ({ threadList: model.threadList }),
  messages: [Shell.Message.GotThreadListMessage],
})
const ConfigSurface = App.surface('Config', {
  model: ({ model }) => ({ config: model.config }),
  messages: [Shell.Message.GotConfigMessage],
})
const PluginManagerSurface = App.surface('PluginManager', {
  model: ({ model }) => ({ pluginManager: model.pluginManager }),
  messages: [Shell.Message.GotPluginManagerMessage],
})
const OnboardingSurface = App.surface('Onboarding', {
  model: ({ model }) => ({ onboarding: model.onboarding }),
  messages: [Shell.Message.GotOnboardingMessage],
})
const PluginsSurface = App.surface('Plugins', {
  model: ({ model }) => ({ plugins: model.plugins }),
  messages: [Shell.Message.GotPluginsMessage],
})
const BudgetsSurface = App.surface('Budgets', {
  model: ({ model }) => ({ budgets: model.budgets }),
  messages: [Shell.Message.GotBudgetsMessage],
})
const BacklogSurface = App.surface('Backlog', {
  model: ({ model }) => ({ backlog: model.backlog }),
  messages: [Shell.Message.GotBacklogMessage],
})
const TracesSurface = App.surface('Traces', {
  model: ({ model }) => ({ traces: model.traces }),
  messages: [Shell.Message.GotTracesMessage],
})
const UsageSurface = App.surface('Usage', {
  model: ({ model }) => ({ usage: model.usage }),
  messages: [Shell.Message.GotUsageMessage],
})
const PanelsSurface = App.surface('Panels', {
  model: ({ model }) => ({ panels: model.panels }),
  messages: [Shell.Message.GotPanelsMessage],
})

const SettingsSurface = App.surface('Settings', {
  model: ({ model }) => ({ settings: model.settings, settingsTabs: model.settingsTabs }),
  messages: [Shell.Message.GotSettingsMessage, Shell.Message.GotSettingsTabsMessage],
})

/** Every contribution's Surface, in one module: `Module.validate` refuses a Surface that names an unknown path or Message. */
export const uiModule = Module.make(App, [
  PanelsSurface,
  ShellSurface,
  RunControlSurface,
  ReviewCardSurface,
  WakeMenuSurface,
  GoalChipSurface,
  ThreadContextSurface,
  ThreadBranchesSurface,
  ThreadViewSurface,
  ThreadListSurface,
  ConfigSurface,
  PluginManagerSurface,
  OnboardingSurface,
  PluginsSurface,
  UsageSurface,
  TracesSurface,
  BudgetsSurface,
  BacklogSurface,
  SettingsSurface,
])

const { placements, children } = Shell

/** The drawer, the overlays and the composer put focus where the eye is. */
/** Hands the layout an open request as its own Message (the helper's command would need the layout's store). */
/** The active tab of the focused group: the thread the shell shows follows it. */
const focusedPanel = (layout: Layout): Panel | undefined => {
  const group = layout.active === null ? undefined : layout.groups[layout.active]
  return group === undefined ? undefined : layout.panels[group.active]
}

const OpenThreadPanel = Command.define('OpenThreadPanel', {
  args: { threadId: Schema.String, title: Schema.String, replace: Schema.Boolean },
  messages: [Shell.Message.GotPanelsMessage],
  execute: ({ threadId, title, replace }: { readonly threadId: string; readonly title: string; readonly replace: boolean }) =>
    Effect.succeed(
      Shell.Message.GotPanelsMessage({
        message: LayoutMessage.OpenedPanel({ kind: shellKinds.thread, params: { threadId }, ...(title === '' ? {} : { title }), replace }),
      }),
    ),
})

const MoveFocus = Command.define('MoveFocus', {
  args: { selector: Schema.String },
  messages: [Shell.Message.MovedFocus],
  execute: ({ selector }: { readonly selector: string }) =>
    Dom.focus(selector).pipe(
      Effect.as(Shell.Message.MovedFocus()),
      Effect.orElseSucceed(() => Shell.Message.MovedFocus()),
    ),
})

const ownSubscriptions = Subscription.make<Model, Message, KernelClient>()(entry => ({
  status: Subscription.persistentEntry(
    Stream.unwrap(KernelClient.use(client => Effect.succeed(client.status))).pipe(
      Stream.map(status => Shell.Message.ReceivedStatus({ status })),
      Stream.catch(() => Stream.make(Shell.Message.ReceivedStatus({ status: 'closed' }))),
    ),
  ),
  // ⌘K / Ctrl-K anywhere, and Escape while an overlay is open: the two keys the page answers outside a field's own.
  keys: entry(
    { paletteOpen: Schema.Boolean, pickerOpen: Schema.Boolean },
    {
      modelToDependencies: model => ({ paletteOpen: model.palette.open, pickerOpen: model.picker.open }),
      dependenciesToStream: ({ paletteOpen, pickerOpen }) =>
        Dom.streamFromKeyBindings<Message>({
          bindings: [
            { keys: 'Mod+K', whileTyping: 'Allow', mapEvent: () => Shell.Message.PressedShortcut() },
            { keys: 'Escape', whileTyping: 'Allow', isEnabled: paletteOpen || pickerOpen, mapEvent: () => Shell.Message.DismissedOverlays() },
          ],
        }),
    },
  ),
  // Plugin UI (`ui.contributions`) registers once connected and again after a reconnect; the layout redraws on it.
  pluginUi: entry(
    { connected: Schema.Boolean },
    {
      modelToDependencies: model => ({ connected: model.status === 'connected' }),
      dependenciesToStream: ({ connected }) =>
        connected
          ? Stream.fromEffect(
              Effect.promise(() => import('./plugin-ui.ts')).pipe(
                Effect.flatMap(module => module.loadPluginUi),
                Effect.map(entries => Shell.Message.LoadedPluginUi({ entries })),
                Effect.orElseSucceed(() => Shell.Message.LoadedPluginUi({ entries: 0 })),
              ),
            )
          : Stream.empty,
    },
  ),
  threadPanelRequest: entry(
    { request: Schema.NullOr(Schema.Struct({ threadId: Schema.String, title: Schema.String, newTab: Schema.Boolean })) },
    {
      modelToDependencies: model => ({ request: model.threadPanelRequest }),
      dependenciesToStream: ({ request }) => (request === null ? Stream.empty : Stream.make(Shell.Message.RequestedThreadPanel(request))),
    },
  ),
  // Follows the focused tab, not the thread: retargeting the focused tab to another thread keeps its id, so only a
  // move of focus to another thread tab switches the shell's thread.
  focusedThreadPanel: entry(
    { panel: Schema.String, threadId: Schema.String, title: Schema.String },
    {
      modelToDependencies: model => {
        const panel = focusedPanel(model.panels.layout)
        const threadId = panel?.kind === shellKinds.thread ? threadOf(panel) : undefined
        return { panel: threadId === undefined ? '' : (panel?.id ?? ''), threadId: threadId ?? '', title: panel?.title ?? '' }
      },
      dependenciesToStream: ({ panel, threadId, title }) => (panel === '' ? Stream.empty : Stream.make(Shell.Message.FocusedThreadPanel({ threadId, title }))),
    },
  ),
  // A palette approval, rejection or interrupt runs once, from the Model: the update never runs Effects itself.
  paletteRequest: entry(
    { request: Schema.NullOr(PaletteAction) },
    {
      modelToDependencies: model => ({ request: model.paletteRequest }),
      dependenciesToStream: ({ request }) =>
        request === null
          ? Stream.empty
          : Stream.fromEffect(
              Effect.gen(function* () {
                const client = yield* KernelClient
                switch (request._tag) {
                  case 'Approve': {
                    const result = yield* client.invoke(runsApprove, { runId: request.runId, approval: request.approval })
                    return Shell.Message.PaletteAnswered({ state: result.run.state })
                  }
                  case 'Reject': {
                    const result = yield* client.invoke(runsReject, {
                      runId: request.runId,
                      approval: request.approval,
                      reason: 'rejected in the command palette',
                    })
                    return Shell.Message.PaletteAnswered({ state: result.run.state })
                  }
                  case 'Interrupt': {
                    const result = yield* client.invoke(agentInterrupt, { runId: request.runId })
                    return Shell.Message.PaletteAnswered({ state: result.state })
                  }
                  case 'AcceptReview': {
                    const review = yield* client.invoke(reviewsAccept, { reviewId: request.reviewId })
                    return Shell.Message.PaletteAnswered({ state: review.status })
                  }
                  case 'RejectReview': {
                    const review = yield* client.invoke(reviewsReject, { reviewId: request.reviewId, reason: 'rejected in the command palette' })
                    return Shell.Message.PaletteAnswered({ state: review.status })
                  }
                  case 'WakeMe':
                    return [
                      Shell.Message.PaletteAnswered({ state: 'wake menu' }),
                      Shell.Message.GotWakeMenuMessage({ message: openWakeMenu(request.threadId) }),
                    ]
                  case 'ResumeBudget': {
                    const outcome = yield* client.invoke(budgetsResume, { id: request.budgetId })
                    return Shell.Message.PaletteAnswered({ state: `${outcome.resumed.length} resumed` })
                  }
                  case 'RunTool': {
                    const tools = yield* client.invoke(toolsList, { operations: [request.operation] })
                    const tool = tools.tools[0]
                    if (tool === undefined) return Shell.Message.PaletteFailed({ message: `${request.operation} is no longer exposed; reopen the palette` })
                    return Shell.Message.PaletteToolAnswered({ result: yield* PaletteTools.run({ client, tool, input: request.input }) })
                  }
                  default:
                    return Shell.Message.PaletteFailed({ message: 'the palette asked for an action this page does not run' })
                }
              }).pipe(
                Effect.catch(error => Effect.succeed(Shell.Message.PaletteFailed({ message: describeError(error) }))),
                Effect.map((answer): ReadonlyArray<Message> => (Array.isArray(answer) ? answer : [answer])),
              ),
            ).pipe(Stream.flatMap(Stream.fromIterable)),
    },
  ),
  // Every open reads tools.list again, so an operation a plugin just exposed is an action without a page reload.
  paletteTools: entry(
    { open: Schema.Boolean },
    {
      modelToDependencies: model => ({ open: model.palette.open }),
      dependenciesToStream: ({ open }) =>
        open
          ? Stream.fromEffect(
              KernelClient.use(client => client.invoke(toolsList, {})).pipe(
                Effect.map(result => Shell.Message.PaletteToolsLoaded({ tools: result.tools })),
                Effect.catch(error => Effect.succeed(Shell.Message.PaletteFailed({ message: describeError(error) }))),
              ),
            )
          : Stream.empty,
    },
  ),
  // Every open reads the catalog again: a plugin reload can add an agent or a model without a page reload.
  pickerCatalog: entry(
    { open: Schema.Boolean },
    {
      modelToDependencies: model => ({ open: model.picker.open }),
      dependenciesToStream: ({ open }) =>
        open
          ? Stream.fromEffect(
              Effect.gen(function* () {
                const client = yield* KernelClient
                const [agents, models] = yield* Effect.all([client.invoke(agentsList, {}), client.invoke(modelsList, {})], {
                  concurrency: 'unbounded',
                })
                return Shell.Message.PickerCatalog({ agents, models })
              }).pipe(Effect.catch(error => Effect.succeed(Shell.Message.PickerFailed({ message: describeError(error) })))),
            )
          : Stream.empty,
    },
  ),
  // Typing restarts the entry, so the delay debounces: only the query that rests for 150 ms reaches the kernel.
  paletteThreads: entry(
    { open: Schema.Boolean, query: Schema.String },
    {
      modelToDependencies: model => ({ open: model.palette.open, query: model.palette.query }),
      dependenciesToStream: ({ open, query }) => {
        const trimmed = query.trim()
        if (!open || trimmed === '') return Stream.empty
        return Stream.fromEffect(
          Effect.sleep(Duration.millis(150)).pipe(
            Effect.andThen(KernelClient.use(client => client.invoke(threadsSearch, { query: trimmed, limit: 6 }))),
            Effect.map(result => Shell.Message.PaletteFoundHits({ hits: result.hits })),
            Effect.catch(error => Effect.succeed(Shell.Message.PaletteFailed({ message: describeError(error) }))),
          ),
        )
      },
    },
  ),
}))

/** A finished run says nothing; the rest show in the header. */
const runStateWords = new Map([
  ['queued', 'Starting'],
  ['running', 'Running'],
  ['waitingApproval', 'Needs approval'],
  ['paused', 'Paused'],
  ['failed', 'Failed'],
  ['cancelled', 'Stopped'],
])

const IconStyle = ButtonStyles.icon
const SecondaryStyle = ButtonStyles.secondarySm
const SettingsButtonStyle = ButtonStyles.ghost
const DialogStyle = Recipes.Dialog.style({ size: 'lg' })
const TabsStyle = Recipes.Tabs.style({})

const dotBase = { flex: 'none', width: '8px', height: '8px', marginInline: 1, borderRadius: 'round' } as const

/** The connection dot beside Settings: amber while connecting, green when connected, red once closed. */
const connectionDots = {
  connecting: css.class(dotBase, { backgroundColor: 'warning' }),
  connected: css.class(dotBase, { backgroundColor: 'success' }),
  closed: css.class(dotBase, { backgroundColor: 'danger' }),
}

const connectionDot = (status: string): string =>
  status === 'connected' ? connectionDots.connected : status === 'closed' ? connectionDots.closed : connectionDots.connecting

const runDotBase = { width: '7px', height: '7px', borderRadius: 'round' } as const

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
  app: css.class({ display: 'grid', gridTemplateColumns: '264px minmax(0, 1fr)', height: '100dvh', phone: { gridTemplateColumns: 'minmax(0, 1fr)' } }),
  drawerOnly: css.class({ display: 'none', phone: { display: 'inline-flex' } }),
  scrim: css.class({
    display: 'none',
    phone: { '[data-sidebar="open"] &': { position: 'fixed', inset: 0, zIndex: 10, display: 'block', backgroundColor: 'scrim' } },
  }),
  sidebar: css.class({
    display: 'flex',
    flexDirection: 'column',
    minHeight: 0,
    backgroundColor: 'bg-sidebar',
    borderRightWidth: '1px',
    borderRightStyle: 'solid',
    borderRightColor: 'border',
    phone: {
      position: 'fixed',
      inset: '0 auto 0 0',
      zIndex: 20,
      width: 'min(300px, 85vw)',
      visibility: 'hidden',
      transform: 'translateX(-100%)',
      // Enter on the drawer curve; visibility flips after the slide so the closed drawer leaves the tab order.
      transitionProperty: 'transform, visibility',
      transitionDuration: 'slow',
      transitionTimingFunction: 'drawer',
      '[data-sidebar="open"] &': { visibility: 'visible', transform: 'none', boxShadow: 'popover' },
    },
  }),
  sidebarHead: css.class({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: '52px',
    paddingBlock: 0,
    paddingRight: 1,
    paddingLeft: 2,
  }),
  brand: css.class({ fontSize: 'md', fontWeight: 'semibold', letterSpacing: 'normal' }),
  sidebarFoot: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    padding: 1,
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: 'border',
  }),
  settingsButton: css.class({ flex: 1, minWidth: 0, justifyContent: 'flex-start' }),
  main: css.class({
    display: 'flex',
    flexDirection: 'column',
    minWidth: 0,
    minHeight: 0,
    height: '100dvh',
    // The layout (and the boundary Foldkit may wrap it in) fills the main area.
    '& > *': { flex: 1, width: '100%', minWidth: 0, minHeight: 0 },
  }),
  panel: css.class({ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }),
  statusRow: css.class({
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 0.5,
    paddingInline: 1.5,
    paddingBlock: 1,
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: 'border',
    color: 'fg-muted',
    fontSize: 'xs',
  }),
  sidebarSlot: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, paddingInline: 1, paddingBlock: 1 }),
  peek: css.class({ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 1.5, padding: 3, phone: { padding: 2 } }),
  peekTitle: css.class({ margin: 0, maxWidth: '100%', fontSize: 'md', fontWeight: 500, color: 'fg', overflowWrap: 'anywhere' }),
  header: css.class({
    display: 'flex',
    flex: 'none',
    alignItems: 'center',
    gap: 1,
    minHeight: '52px',
    paddingBlock: 0,
    paddingInline: 2,
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
    '[data-empty="true"] &': { borderBottomColor: 'transparent' },
    phone: { paddingInline: 1 },
  }),
  // The title keeps room for a few words on a phone; the model chip gives way first (it truncates).
  title: css.class({ flex: 1, minWidth: 0, margin: 0, fontSize: 'base', fontWeight: 'semibold', phone: { minWidth: '96px' } }),
  meta: css.class({ display: 'flex', flex: '0 1 auto', minWidth: 0, alignItems: 'center', gap: 1.5, phone: { gap: 1 } }),
  chip: css.class({
    minWidth: 0,
    maxWidth: '220px',
    $raw: { padding: '3px 8px' },
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'full',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    fontFamily: 'mono',
    fontSize: '2xs',
    lineHeight: 'tight',
    cursor: 'pointer',
    _hover: { borderColor: 'border-strong', backgroundColor: 'bg-hover', color: 'fg' },
    '&[aria-expanded="true"], &[aria-expanded="true"]:hover': { borderColor: 'border-strong', backgroundColor: 'bg-active', color: 'fg' },
  }),
  headerButton: css.class({ width: '30px', minWidth: '30px', height: '30px', minHeight: '30px', padding: 0 }),
  runState: css.class({ display: 'inline-flex', flex: 'none', alignItems: 'center', gap: 0.75, color: 'fg-muted', fontSize: 'xs', whiteSpace: 'nowrap' }),
  // A phone header has no room for the words: the dot carries the state, the words stay for screen readers.
  runWords: css.class({ phone: { position: 'absolute', width: '1px', height: '1px', overflow: 'hidden', clipPath: 'inset(50%)' } }),
  scroll: css.class({
    display: 'flex',
    flex: 1,
    flexDirection: 'column-reverse',
    minHeight: 0,
    overflowY: 'auto',
    // Short content sits at the top through an auto margin, not `justify-content: flex-end`: that one sends a long
    // timeline's overflow past the bottom edge, where it cannot be scrolled to (the approval card ended under the composer).
    '& > :first-child': { marginBottom: 'auto' },
    '[data-empty="true"] &': { flex: '0 0 auto', marginTop: 'auto' },
  }),
  timelineColumn: css.class(columnBase, { paddingTop: 3, paddingBottom: 2, phone: { paddingTop: 2, paddingBottom: 1.5 } }),
  composerColumn: css.class(columnBase, {
    flex: 'none',
    paddingTop: 0,
    $raw: { paddingBottom: 'max(16px, env(safe-area-inset-bottom))' },
    phone: { paddingBottom: 1.5 },
    '[data-empty="true"] &': { marginBottom: 'auto', $raw: { paddingBottom: '12dvh' } },
  }),
  // More sections than fit (plugins add theirs): the tab strip scrolls on its own, the sheet never pans sideways.
  settingsSheet: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1.5,
    minWidth: 0,
    '& [role="tablist"]': { minWidth: 0, maxWidth: '100%', overflowX: 'auto', scrollbarWidth: 'none' },
    '& [role="tablist"] > [role="tab"]': { flex: '0 0 auto' },
  }),
  settingsHead: css.class({ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }),
  settingsSubhead: css.class({ margin: 0, fontSize: 'md', fontWeight: 'semibold' }),
}

const sidebarView = (model: Model, h: HtmlBuilder<Message>): Html => {
  const shell = Surface.read(ShellSurface, model)
  return h.aside(
    [
      h.Id('sidebar'),
      h.Class(classes(styles.sidebar, phoneTargets)),
      h.AriaLabel('Threads'),
      h.OnKeyDownPreventDefault(key => (key === 'Escape' && shell.sidebarOpen ? Option.some(Shell.Message.ClosedSidebar()) : Option.none())),
    ],
    [
      h.div(
        [h.Class(styles.sidebarHead)],
        [
          h.span([h.Class(styles.brand)], ['maocode']),
          Button.view(
            {
              label: 'Close threads',
              icon: icon('close', h),
              style: IconStyle,
              onClick: Shell.Message.ClosedSidebar(),
              attributes: { button: [h.Class(styles.drawerOnly)] },
            },
            h,
          ),
        ],
      ),
      children.threadList.view(model, h, { activeId: model.threadView.threadId }),
      filled(shellSlots.sidebar) ? h.div([h.Class(styles.sidebarSlot)], [sidebarSlot(model, h, { slot: { name: shellSlots.sidebar, input: {} } })]) : null,
      // Plugin status items (`statusbar.items`): one quiet row above the footer, wrapping when crowded.
      filled(shellSlots.statusbar)
        ? h.div([h.Class(styles.statusRow), h.DataAttribute('statusbar', '')], [statusSlot(model, h, { slot: { name: shellSlots.statusbar, input: {} } })])
        : null,
      h.div(
        [h.Class(styles.sidebarFoot)],
        [
          boardLauncher(Surface.read(BacklogSurface, model).backlog, h, Shell.Message.GotBacklogMessage({ message: BacklogMessage.Opened() })),
          Button.view(
            {
              label: 'Settings',
              icon: icon('settings', h),
              style: SettingsButtonStyle,
              onClick: Shell.Message.OpenedSettings(),
              attributes: { button: [h.Id('open-settings'), h.Class(styles.settingsButton)] },
            },
            h,
          ),
          h.span(
            [h.Id('connection'), h.Class(connectionDot(shell.status)), h.DataAttribute('status', shell.status), h.Title(`Connection ${shell.status}`)],
            [h.span([h.Class(srOnly)], [shell.status])],
          ),
        ],
      ),
    ],
  )
}

const headerView = (model: Model, h: HtmlBuilder<Message>): Html => {
  const { threadView } = Surface.read(ThreadViewSurface, model)
  const { runControl } = Surface.read(RunControlSurface, model)
  const words = runStateWords.get(runControl.state)
  const chipLabel = threadView.agent.model !== '' ? threadView.agent.model : threadView.agent.id !== '' ? threadView.agent.id : 'Choose model'
  return h.header(
    [h.Class(classes(styles.header, phoneTargets))],
    [
      Button.view(
        {
          label: 'Threads',
          icon: icon('panel', h),
          style: IconStyle,
          onClick: Shell.Message.ToggledSidebar(),
          attributes: { button: [h.Id('open-sidebar'), h.Class(styles.drawerOnly), h.AriaExpanded(model.sidebarOpen), h.AriaControls('sidebar')] },
        },
        h,
      ),
      h.h1([h.Id('thread-title'), h.Class(classes(styles.title, truncate))], [threadView.threadId === '' ? '' : threadView.title]),
      h.div(
        [h.Class(styles.meta)],
        [
          h.button(
            [
              h.Id('model-chip'),
              h.Class(classes(styles.chip, truncate)),
              h.Title(
                `Agent ${threadView.agent.id === '' ? 'default' : threadView.agent.id}, model ${threadView.agent.model === '' ? 'default' : threadView.agent.model}`,
              ),
              h.AriaExpanded(model.picker.open),
              h.AriaHasPopup('dialog'),
              h.AriaControls('model-picker'),
              h.OnClick(Shell.Message.ToggledPicker()),
            ],
            [chipLabel],
          ),
          budgetIndicator(Surface.read(BudgetsSurface, model).budgets, threadView.threadId, h),
          children.goalChip.view(model, h),
          // Plugin header actions (`thread.header.actions`), ordered by their before/after.
          ...(threadView.threadId === ''
            ? []
            : [headerSlot(model, h, { slot: { name: threadHeaderSlot, input: { threadId: threadView.threadId }, key: threadView.threadId } })]),
          contextMeterPart(model, h, { part: 'header' }),
          children.threadBranches.view(model, h, { threadId: threadView.threadId }),
          children.wakeMenu.view(model, h, {
            threadId: threadView.threadId,
            runId: runControl.runId,
            runActive: ['queued', 'running', 'waitingApproval', 'waiting', 'paused'].includes(runControl.state),
          }),
          Button.view(
            {
              label: 'Commands',
              icon: icon('search', h),
              style: IconStyle,
              onClick: Shell.Message.OpenedPalette(),
              attributes: { button: [h.Id('open-palette'), h.Class(styles.headerButton)] },
            },
            h,
          ),
          h.span(
            [h.Id('run-state'), h.Class(styles.runState), h.DataAttribute('state', runControl.state), h.AriaLive('polite')],
            words === undefined
              ? [h.span([h.Class(srOnly)], [runControl.state])]
              : [h.span([h.Class(runDot(runControl.state))], []), h.span([h.Class(styles.runWords)], [words])],
          ),
        ],
      ),
    ],
  )
}

const settingsView = (model: Model, h: HtmlBuilder<Message>): Html => {
  const { settings, settingsTabs } = Surface.read(SettingsSurface, model)
  const titles = Object.fromEntries(model.threadList.threads.map(thread => [thread.id, thread.title]))
  return h.submodel({
    slotId: settings.id,
    model: settings,
    view: UiDialog.view,
    viewInputs: {
      toView: Dialog.toView([DialogStyle.mixin, ...Dialog.focusReturn], { h, isLeaving: Dialog.isLeaving(settings) }, dialog =>
        h.dialog(
          dialog.dialog,
          dialog.isVisible
            ? [
                h.div(dialog.backdrop),
                h.div(dialog.panel, [
                  h.div(
                    [h.Class(classes(styles.settingsSheet, phoneTargets))],
                    [
                      h.div(
                        [h.Class(styles.settingsHead)],
                        [h.h2(dialog.title, ['Settings']), h.button([...dialog.closeButton, h.AriaLabel('Close settings')], [icon('close', h)])],
                      ),
                      Tabs.view(
                        {
                          model: settingsTabs,
                          onMessage: message => Shell.Message.GotSettingsTabsMessage({ message }),
                          label: 'Settings sections',
                          value: model.settingsTab,
                          style: TabsStyle,
                          tabs: [
                            { value: 'general', label: 'General', panel: children.config.view(model, h) },
                            {
                              value: 'plugins',
                              label: 'Plugins',
                              // The manager first; the hot-plugin versions (history and revert) below it.
                              panel: h.div(
                                [h.Class(settingsPanel)],
                                [
                                  children.pluginManager.view(model, h),
                                  h.h3([h.Class(styles.settingsSubhead)], ['Plugin file versions']),
                                  children.plugins.view(model, h),
                                ],
                              ),
                            },
                            { value: 'usage', label: 'Usage', panel: children.usage.view(model, h, { titles }) },
                            { value: 'traces', label: 'Traces', panel: children.traces.view(model, h) },
                            { value: 'budgets', label: 'Budgets', panel: children.budgets.view(model, h) },
                            // One tab per plugin section (`settings.sections`), in their declared order.
                            ...orderContributions(registry.slotItems(shellSlots.settings)).ordered.map(item => ({
                              value: `plugin:${item.id}`,
                              label: item.title ?? item.id,
                              panel: h.div(
                                [h.Class(settingsPanel), h.DataAttribute('settings-section', item.id)],
                                [settingsSlot(model, h, { slot: { name: shellSlots.settings, input: {}, key: 'settings', item: item.id } })],
                              ),
                            })),
                          ],
                        },
                        h,
                      ),
                    ],
                  ),
                ]),
              ]
            : [],
        ),
      ),
    },
    toParentMessage: message => Shell.Message.GotSettingsMessage({ message }),
  })
}

/** The thread panel: header, timeline and composer, the shell's own view of the open thread. */
const threadPanel = (model: Model, h: HtmlBuilder<Message>): Html => {
  const empty = model.threadView.threadId === ''
  return h.div(
    [h.Class(styles.panel)],
    [
      headerView(model, h),
      h.div(
        [h.Class(styles.scroll)],
        [
          h.div(
            [h.Class(styles.timelineColumn)],
            [
              // The first-run checklist sits on the empty page until setup is done or skipped.
              ...(empty ? [children.onboarding.view(model, h)] : []),
              threadPart(model, h, {
                part: 'timeline',
                toolCard: row =>
                  filled(shellSlots.toolCard(row.tool))
                    ? toolCardSlot(model, h, {
                        slot: { name: shellSlots.toolCard(row.tool), input: { threadId: model.threadView.threadId, callId: row.callId }, key: row.callId },
                      })
                    : null,
              }),
              children.runControl.view(model, h, { call: pendingCall(model.threadView) }),
              children.reviewCard.view(model, h),
            ],
          ),
        ],
      ),
      h.div(
        [h.Class(styles.composerColumn)],
        [
          planModePart(model, h, { part: 'composer' }),
          composerPart(model, h, {
            part: 'composer',
            ...(filled(shellSlots.composer)
              ? {
                  accessories: composerSlot(model, h, {
                    slot: { name: shellSlots.composer, input: { threadId: model.threadView.threadId }, key: model.threadView.threadId },
                  }),
                }
              : {}),
          }),
        ],
      ),
    ],
  )
}

const panelPadding = css.class({ boxSizing: 'border-box', height: '100%', overflowY: 'auto', padding: 3, phone: { padding: 2 } })

/**
 * A thread tab that is not the one the shell is showing (another group, a floating group): its title and a way to
 * bring it in. The live thread view (timeline, composer, run) follows the focused thread tab.
 */
const threadPeek = (model: Model, h: HtmlBuilder<Message>, panel: Panel): Html => {
  const threadId = threadOf(panel)
  return h.div(
    [h.Class(styles.peek), h.DataAttribute('thread-peek', threadId)],
    [
      h.p([h.Class(styles.peekTitle)], [panelTitle(model, panel) ?? 'Thread']),
      Button.view(
        {
          label: 'Show this thread',
          style: SecondaryStyle,
          onClick: Shell.Message.ShowedThreadPanel({ threadId }),
          attributes: { button: [h.DataAttribute('show-thread', threadId)] },
        },
        h,
      ),
    ],
  )
}

/** A thread tab's live title: the open thread's, else the list's, else what the tab was opened with. */
const panelTitle = (model: Model, panel: Panel): string | undefined => {
  if (panel.kind !== shellKinds.thread) return undefined
  const threadId = threadOf(panel)
  if (threadId === '') return 'New thread'
  if (threadId === model.threadView.threadId && model.threadView.title !== '') return model.threadView.title
  return model.threadList.threads.find(thread => thread.id === threadId)?.title ?? panel.title
}

/** Draws the shell's panel kinds; a plugin's kind with a hosted body never reaches here. */
const panelView = (model: Model, h: HtmlBuilder<Message>, panel: Panel): Html => {
  // The focused thread tab is the live view, also in the moment between a new thread and its tab following it.
  if (panel.kind === shellKinds.thread)
    return panel.id === focusedPanel(model.panels.layout)?.id || threadOf(panel) === model.threadView.threadId
      ? threadPanel(model, h)
      : threadPeek(model, h, panel)
  const titles = Object.fromEntries(model.threadList.threads.map(thread => [thread.id, thread.title]))
  if (panel.kind === shellKinds.usage) return h.div([h.Class(panelPadding)], [children.usage.view(model, h, { titles })])
  if (panel.kind === shellKinds.traces) return h.div([h.Class(panelPadding)], [children.traces.view(model, h)])
  return h.p([h.Class(panelPadding)], [`No view for the ${panel.kind} panel: enable the plugin that provides it, or close this tab.`])
}

const headerSlot = children.panels.viewIn('thread-header-slot')
const settingsSlot = children.panels.viewIn('settings-sections-slot')
const sidebarSlot = children.panels.viewIn('sidebar-sections-slot')
const statusSlot = children.panels.viewIn('statusbar-items-slot')
const composerSlot = children.panels.viewIn('composer-accessories-slot')
const paletteSlot = children.panels.viewIn('palette-actions-slot')
const toolCardSlot = children.panels.viewIn('timeline-card-slot')

/** The named slots the shell draws; a plugin adds items with `contributeUi` (packages/docklayout README, "Slots"). */
const shellSlots = {
  threadHeader: threadHeaderSlot,
  settings: 'settings.sections',
  sidebar: 'sidebar.sections',
  statusbar: 'statusbar.items',
  composer: 'thread.composer.accessories',
  palette: 'palette.actions',
  toolCard: (tool: string) => `timeline.card:${tool}`,
} as const

/** A slot is drawn only when something is contributed to it: an empty slot leaves no wrapper or gap. */
const filled = (name: string) => registry.slotItems(name).length > 0

const threadPart = children.threadView.viewIn('thread-timeline')
const composerPart = children.threadView.viewIn('thread-composer')
const contextMeterPart = children.threadContext.viewIn('context-meter')
const planModePart = children.threadContext.viewIn('plan-mode')

const view = (model: Model, h: HtmlBuilder<Message>): Document => {
  const empty = model.threadView.threadId === ''
  const pending = model.runControl.pendingApproval
  const paletteContext = {
    threadId: model.threadView.threadId,
    runId: model.runControl.runId,
    busy: model.threadView.busy,
    pendingApproval: pending === null || model.runControl.runId === '' ? null : { runId: model.runControl.runId, approval: pending.key },
    pendingReview: model.reviewCard.review?.status === 'pending' ? { reviewId: model.reviewCard.review.id } : null,
    heldBudgets: Surface.read(BudgetsSurface, model).budgets.statuses.flatMap(status =>
      status.held.length === 0 ? [] : [{ budgetId: status.id, runs: status.held.length }],
    ),
  }
  return {
    title: empty ? 'maocode' : `${model.threadView.title} · maocode`,
    body: h.div(
      [h.Class(styles.app), h.DataAttribute('sidebar', model.sidebarOpen ? 'open' : 'closed')],
      [
        sidebarView(model, h),
        h.div([h.Class(styles.scrim), h.AriaHidden(true), h.OnClick(Shell.Message.ClosedSidebar())], []),
        h.main(
          [h.Id('thread-view'), h.Class(styles.main), h.DataAttribute('empty', empty ? 'true' : 'false')],
          [children.panels.view(model, h, { panelView: panel => panelView(model, h, panel), panelTitle: panel => panelTitle(model, panel) })],
        ),
        settingsView(model, h),
        children.backlog.view(model, h),
        pickerView(
          {
            model: model.picker,
            selected: { agentId: model.threadView.agent.id, model: model.threadView.agent.model },
            onQuery: value => Shell.Message.PickerTyped({ value }),
            onMove: key => Shell.Message.PickerMoved({ key }),
            onRun: key => Shell.Message.PickerRan({ key }),
            onClose: Shell.Message.ClosedPicker(),
          },
          h,
        ),
        paletteView(
          {
            model: model.palette,
            context: paletteContext,
            onQuery: value => Shell.Message.PaletteTyped({ value }),
            onMove: key => Shell.Message.PaletteMoved({ key }),
            onRun: action => Shell.Message.PaletteRan({ action }),
            onClose: Shell.Message.ClosedPalette(),
            onToolEdit: (key, value) => Shell.Message.PaletteToolEdited({ key, value }),
            onToolConfirm: Shell.Message.PaletteToolConfirmed(),
            onToolSubmit: Shell.Message.PaletteToolSubmitted(),
            onToolBack: Shell.Message.PaletteToolBack(),
            ...(filled(shellSlots.palette) ? { pluginActions: paletteSlot(model, h, { slot: { name: shellSlots.palette, input: paletteContext } }) } : {}),
          },
          h,
        ),
      ],
    ),
  }
}

/** A thread's own picker choice, or the installation default; starting a new thread drops an unused draft choice. */
const openThreadFrom = (model: Model, threadId: string, title: string): Model => {
  const { [newThreadChoiceKey]: _discarded, ...choices } = model.agentChoices
  return {
    ...model,
    sidebarOpen: false,
    threadPanelRequest: { threadId, title, newTab: false },
    palette: paletteInitial,
    paletteRequest: null,
    picker: pickerInitial,
    threadView: openThread(model.threadView, threadId, title, threadId === '' ? undefined : choices[threadId]),
    runControl: runControlInitial(''),
    reviewCard: reviewCardInitial(threadId),
    wakeMenu: wakeMenuInitial,
    goalChip: goalChipInitial(threadId),
    threadContext: threadContextInitial(threadId),
    agentChoices: choices,
  }
}

const closePalette = (model: Model) => ({
  model: { ...model, palette: paletteInitial },
  commands: [MoveFocus({ selector: '#message-draft' })],
})

/** The Foldkit runtime config the shell's assembly builds: children placed, their Messages routed through one update. */
export const threadsApplication = placements.runtime({
  Model: Shell.Model,
  initial: {
    status: 'connecting',
    sidebarOpen: false,
    settingsTab: 'general',
    agentChoices: {},
    palette: paletteInitial,
    paletteRequest: null,
    picker: pickerInitial,
    threadPanelRequest: null,
  },
  update: placements.update((model, message) =>
    Match.valueTags(message, {
      ReceivedStatus: ({ status }) => ({ model: { ...model, status } }),
      ToggledSidebar: () => ({
        model: { ...model, sidebarOpen: !model.sidebarOpen },
        commands: [MoveFocus({ selector: model.sidebarOpen ? '#open-sidebar' : '#new-thread' })],
      }),
      ClosedSidebar: () => (model.sidebarOpen ? { model: { ...model, sidebarOpen: false }, commands: [MoveFocus({ selector: '#open-sidebar' })] } : { model }),
      MovedFocus: () => ({ model }),
      LoadedPluginUi: () => ({ model }),
      RequestedThreadPanel: ({ threadId, title, newTab }) => ({
        model: { ...model, threadPanelRequest: null },
        commands: [OpenThreadPanel({ threadId, title, replace: !newTab })],
      }),
      // The layout focused another thread tab (a click, a key, the phone switcher): the shell shows that thread.
      FocusedThreadPanel: ({ threadId, title }) =>
        threadId === model.threadView.threadId ? { model } : { model: { ...openThreadFrom(model, threadId, title), threadPanelRequest: null } },
      ShowedThreadPanel: ({ threadId }) => ({ model, commands: [OpenThreadPanel({ threadId, title: '', replace: false })] }),
      OpenedSettings: () => children.settings.helpers.open()({ ...model, sidebarOpen: false }),
      ToggledPicker: () =>
        model.picker.open
          ? { model: { ...model, picker: pickerInitial }, commands: [MoveFocus({ selector: '#model-chip' })] }
          : { model: { ...model, picker: { ...pickerInitial, open: true, loading: true } }, commands: [MoveFocus({ selector: '#picker-search' })] },
      ClosedPicker: () => ({ model: { ...model, picker: pickerInitial }, commands: [MoveFocus({ selector: '#model-chip' })] }),
      PickerTyped: ({ value }) => ({ model: { ...model, picker: { ...model.picker, query: value, active: '' } } }),
      PickerMoved: ({ key }) => ({ model: { ...model, picker: { ...model.picker, active: key } } }),
      PickerCatalog: ({ agents, models }) => ({ model: { ...model, picker: { ...model.picker, agents, models, loading: false, error: '' } } }),
      PickerFailed: ({ message }) => ({ model: { ...model, picker: { ...model.picker, loading: false, error: message } } }),
      PickerRan: ({ key }) => {
        const row = Picker.rows(model.picker).find(candidate => candidate.key === key)
        if (row === undefined || !row.available) return { model }
        const picked = Picker.choiceOfRow(row, model.threadView.agent.id)
        const choice = { id: picked.agentId, model: picked.model }
        const choiceKey = model.threadView.threadId === '' ? newThreadChoiceKey : model.threadView.threadId
        return {
          model: {
            ...model,
            picker: pickerInitial,
            threadView: { ...model.threadView, agent: choice },
            agentChoices: { ...model.agentChoices, [choiceKey]: choice },
          },
          commands: [MoveFocus({ selector: '#model-chip' })],
        }
      },
      OpenedPalette: () =>
        model.palette.open
          ? { model }
          : {
              model: { ...model, picker: pickerInitial, palette: { ...paletteInitial, open: true } },
              commands: [MoveFocus({ selector: '#palette-input' })],
            },
      ClosedPalette: () => closePalette(model),
      PressedShortcut: () =>
        model.palette.open
          ? closePalette(model)
          : {
              model: { ...model, picker: pickerInitial, palette: { ...paletteInitial, open: true } },
              commands: [MoveFocus({ selector: '#palette-input' })],
            },
      DismissedOverlays: () =>
        model.palette.open
          ? closePalette(model)
          : model.picker.open
            ? { model: { ...model, picker: pickerInitial }, commands: [MoveFocus({ selector: '#model-chip' })] }
            : { model },
      PaletteTyped: ({ value }) => ({
        model: { ...model, palette: { ...model.palette, query: value, active: '', hits: [], loading: value.trim() !== '', error: '' } },
      }),
      PaletteMoved: ({ key }) => ({ model: { ...model, palette: { ...model.palette, active: key } } }),
      PaletteFoundHits: ({ hits }) => ({ model: { ...model, palette: { ...model.palette, hits, loading: false, error: '' } } }),
      PaletteAnswered: () => ({
        model: { ...model, palette: paletteInitial, paletteRequest: null },
        commands: [MoveFocus({ selector: '#message-draft' })],
      }),
      PaletteFailed: ({ message }) => ({
        model: { ...model, palette: { ...model.palette, answering: false, loading: false, error: message }, paletteRequest: null },
      }),
      PaletteToolsLoaded: ({ tools }) => ({ model: { ...model, palette: { ...model.palette, tools } } }),
      PaletteToolEdited: ({ key, value }) =>
        model.palette.form === null
          ? { model }
          : {
              model: {
                ...model,
                palette: { ...model.palette, form: { ...model.palette.form, values: { ...model.palette.form.values, [key]: value }, error: '' } },
              },
            },
      PaletteToolConfirmed: () =>
        model.palette.form === null
          ? { model }
          : { model: { ...model, palette: { ...model.palette, form: { ...model.palette.form, confirmed: !model.palette.form.confirmed, error: '' } } } },
      PaletteToolSubmitted: () => {
        const form = model.palette.form
        const tool = form === null ? undefined : model.palette.tools.find(each => each.operation === form.operation)
        if (form === null || tool === undefined) return { model }
        const built = PaletteTools.inputOf(tool, form)
        if ('error' in built) return { model: { ...model, palette: { ...model.palette, form: { ...form, error: built.error } } } }
        const action = { _tag: 'RunTool' as const, operation: tool.operation, input: built.input }
        return { model: { ...model, paletteRequest: action, palette: { ...model.palette, answering: true, error: '' } } }
      },
      PaletteToolBack: () => ({
        model: { ...model, palette: { ...model.palette, form: null, result: null, error: '' } },
        commands: [MoveFocus({ selector: '#palette-input' })],
      }),
      // The form stays open with its result: the same action can run again with other values.
      PaletteToolAnswered: ({ result }) => ({ model: { ...model, paletteRequest: null, palette: { ...model.palette, answering: false, result, error: '' } } }),
      PaletteRan: ({ action }) => {
        switch (action._tag) {
          case 'OpenTool':
            return {
              model: { ...model, palette: { ...model.palette, form: toolFormFor(action.operation), result: null, error: '' } },
              commands: [MoveFocus({ selector: '#tool-form input, #tool-form select, #tool-form textarea, #tool-run' })],
            }
          case 'RunTool':
            return { model: { ...model, paletteRequest: action, palette: { ...model.palette, answering: true, error: '' } } }
          case 'Approve':
          case 'Reject':
          case 'Interrupt':
          case 'AcceptReview':
          case 'RejectReview':
          case 'ResumeBudget':
          case 'WakeMe':
            return {
              model: { ...model, paletteRequest: action, palette: { ...model.palette, answering: true, error: '' } },
            }
          case 'NewThread':
            return { model: openThreadFrom(model, '', ''), commands: [MoveFocus({ selector: '#message-draft' })] }
          case 'SwitchThread':
            return { model: openThreadFrom(model, action.threadId, action.title), commands: [MoveFocus({ selector: '#message-draft' })] }
          case 'OpenSettings':
            return children.settings.helpers.open()({ ...model, sidebarOpen: false, palette: paletteInitial })
          case 'ChangeModel':
            return {
              model: { ...model, palette: paletteInitial, picker: { ...pickerInitial, open: true, loading: true } },
              commands: [MoveFocus({ selector: '#picker-search' })],
            }
        }
      },
    }),
  ),
  subscriptions: ownSubscriptions,
  view,
})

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
import { classes, phoneTargets, settingsPanel, srOnly } from './design/common.ts'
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
import { openWakeMenu } from './views/wake-menu.ts'
import { ThreadList } from './views/thread-list.ts'
import { Usage } from './views/usage.ts'
import { Traces } from './views/traces.ts'
import { budgetIndicator, Budgets } from './views/budgets.ts'
import { Backlog, boardLauncher, Message as BacklogMessage } from './views/backlog.ts'
import { ButtonStyles } from './ui/button.ts'
import { scopedId, withIdScope } from './id-scope.ts'
import { installEvents, promptInstall } from './install.ts'
import { showThread, ThreadPanel, ThreadPanelMessage, type ThreadPanelModel } from './thread-panel.ts'
import { type Layout, LayoutStore, Message as LayoutMessage, orderContributions } from '@maocode/docklayout'
import type { Panel } from '@maocode/docklayout'
import { placeable } from './views/lazy-bundle.ts'
import { Panels, registry, shellKinds, threadHeaderSlot, threadOf } from './layout.ts'

/** The key the per-thread agent choices use for a thread that does not exist yet. */
const newThreadChoiceKey = 'new'

const ThreadPanelRequest = Schema.Struct({ threadId: Schema.String, title: Schema.String, newTab: Schema.Boolean, panel: Schema.String })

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
   * subscription hands it to the layout once. `newTab` opens a tab beside the focused one instead of retargeting it;
   * `panel` retargets that thread tab (a panel showing the thread it just created).
   */
  threadPanelRequest: Schema.NullOr(ThreadPanelRequest),
  /** The thread each thread tab showed when the live panels were last matched to the layout, by panel id. */
  threadSync: Schema.Record(Schema.String, Schema.String),
  /** The thread tab the shell's chrome (picker, palette, page title) acts on: the focused one, else the last focused. */
  currentPanel: Schema.String,
  /** A run the next panel showing that thread follows (a handoff's), by thread id. */
  runFollow: Schema.Record(Schema.String, Schema.String),
  /** The browser offers to install the app (PWA): the sidebar shows Install until it is installed or dismissed. */
  installable: Schema.Boolean,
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
      RequestedThreadPanel: { request: ThreadPanelRequest },
      SyncedThreadPanels: {},
      LoadedPluginUi: { entries: Schema.Int },
      ChangedInstall: { event: Schema.Literals(['available', 'installed']) },
      PressedInstall: {},
      AnsweredInstall: { outcome: Schema.String },
    }),
    // Every thread tab is a live panel with its own state (thread view, run, review, goal, context, wake, branches),
    // keyed by the layout's panel id: two tabs on two threads stream and run independently. `memo: false`: a kept
    // drawing inside a layout panel sometimes dropped the review card's clicks (2 runs in 13 under load).
    Bundle.withEach('threads', ThreadPanel, {
      memo: false,
      onOut: (out, key) => model => {
        if (out._tag === 'Open')
          return {
            model: {
              ...model,
              threadPanelRequest: { threadId: out.threadId, title: out.title, newTab: false, panel: key },
              runFollow: out.runId === '' ? model.runFollow : { ...model.runFollow, [out.threadId]: out.runId },
            },
          }
        // The panel created its thread: its tab follows, and the new-thread page's model choice moves to the thread.
        const request = { threadId: out.threadId, title: out.title, newTab: false, panel: key }
        const choice = model.agentChoices[newThreadChoiceKey]
        if (choice === undefined) return { model: { ...model, threadPanelRequest: request } }
        const { [newThreadChoiceKey]: _draft, ...rest } = model.agentChoices
        return { model: { ...model, threadPanelRequest: request, agentChoices: { ...rest, [out.threadId]: choice } } }
      },
    }),
    Bundle.withChild('threadList', ThreadList, {
      onOut: out => model => {
        const threadId = out._tag === 'SelectedThread' ? out.threadId : ''
        const title = out._tag === 'SelectedThread' ? out.title : ''
        const { [newThreadChoiceKey]: _draft, ...choices } = model.agentChoices
        return {
          model: {
            ...model,
            threadPanelRequest: { threadId, title, newTab: out._tag === 'SelectedThread' && out.newTab, panel: '' },
            sidebarOpen: false,
            agentChoices: choices,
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
    Bundle.withServices<LayoutStore | KernelClient>(),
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
    installable: model.installable,
  }),
  messages: [
    Shell.Message.ReceivedStatus,
    Shell.Message.ChangedInstall,
    Shell.Message.PressedInstall,
    Shell.Message.AnsweredInstall,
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
const ThreadPanelsSurface = App.surface('ThreadPanels', {
  model: ({ model }) => ({ threads: model.threads, currentPanel: model.currentPanel, threadSync: model.threadSync, runFollow: model.runFollow }),
  messages: [Shell.Message.GotThreadsMessage, Shell.Message.SyncedThreadPanels],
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
  ThreadPanelsSurface,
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

/** The active tab of the focused group. */
const focusedPanel = (layout: Layout): Panel | undefined => {
  const group = layout.active === null ? undefined : layout.groups[layout.active]
  return group === undefined ? undefined : layout.panels[group.active]
}

const threadPanelsOf = (layout: Layout): ReadonlyArray<Panel> => Object.values(layout.panels).filter(panel => panel.kind === shellKinds.thread)

/**
 * Why the live thread panels no longer match the layout (a tab opened, closed, retargeted, or another thread tab
 * focused), as a key that changes with the layout; `''` when they match.
 */
const threadSyncDue = (model: Model): string => {
  const panels = threadPanelsOf(model.panels.layout)
  const focused = focusedPanel(model.panels.layout)
  const stale =
    panels.length !== Object.keys(model.threadSync).length ||
    panels.some(panel => model.threadSync[panel.id] !== threadOf(panel) || model.threads[panel.id] === undefined) ||
    (focused?.kind === shellKinds.thread && focused.id !== model.currentPanel)
  return stale ? panels.map(panel => `${panel.id}=${threadOf(panel)}`).join(',') + `@${focused?.id ?? ''}` : ''
}

type Step = (model: Model) => { readonly model: Model; readonly commands?: ReadonlyArray<Command.Command<Message, never, LayoutStore | KernelClient>> }

/**
 * Matches the live thread panels to the layout's thread tabs: a new tab gets a panel, a closed one loses it, and a tab
 * retargeted to another thread shows that thread (a panel that just created its thread already does). The focused
 * thread tab becomes the one the chrome acts on.
 */
const syncThreads = (model: Model) => {
  const panels = threadPanelsOf(model.panels.layout)
  const open = new Set(panels.map(panel => panel.id))
  const steps: Array<Step> = Object.keys(model.threads).flatMap(key => (open.has(key) ? [] : [children.threads.remove(key)]))
  for (const panel of panels) {
    const threadId = threadOf(panel)
    const thread = { threadId, title: panelTitle(model, panel) ?? '', choice: model.agentChoices[threadId], runId: model.runFollow[threadId] ?? '' }
    const item = model.threads[panel.id]
    if (item === undefined) steps.push(children.threads.add(panel.id, initial => showThread(initial, thread)))
    else if (model.threadSync[panel.id] !== threadId && item.threadView.threadId !== threadId)
      steps.push(current => ({ model: { ...current, threads: { ...current.threads, [panel.id]: showThread(item, thread) } } }))
  }
  const synced = steps.reduce<{ model: Model; commands: ReadonlyArray<Command.Command<Message, never, LayoutStore | KernelClient>> }>(
    (done, step) => {
      const next = step(done.model)
      return { model: next.model, commands: [...done.commands, ...(next.commands ?? [])] }
    },
    { model, commands: [] },
  )
  const focused = focusedPanel(model.panels.layout)
  const currentPanel = focused?.kind === shellKinds.thread ? focused.id : open.has(model.currentPanel) ? model.currentPanel : (panels[0]?.id ?? '')
  return {
    model: {
      ...synced.model,
      threadSync: Object.fromEntries(panels.map(panel => [panel.id, threadOf(panel)])),
      currentPanel,
      runFollow: {},
    },
    commands: synced.commands,
  }
}

/** The panel the chrome acts on, if any thread tab is open. */
const current = (model: Model): ThreadPanelModel | undefined => model.threads[model.currentPanel]

const currentThreadId = (model: Model): string => current(model)?.threadView.threadId ?? ''

/** A selector inside the current thread panel: every panel draws the same ids (the composer is `#message-draft`). */
const inCurrent = (model: Model, selector: string): string => (model.currentPanel === '' ? selector : `[data-wb-body="${model.currentPanel}"] ${selector}`)

const PromptInstall = Command.define('PromptInstall', {
  messages: [Shell.Message.AnsweredInstall],
  execute: Effect.map(promptInstall, outcome => Shell.Message.AnsweredInstall({ outcome })),
})

/** The wake menu of a thread panel, opened from the palette. */
const OpenWakeMenu = Command.define('OpenWakeMenu', {
  args: { panel: Schema.String, threadId: Schema.String },
  messages: [Shell.Message.GotThreadsMessage],
  execute: ({ panel, threadId }: { readonly panel: string; readonly threadId: string }) =>
    Effect.succeed(Shell.Message.GotThreadsMessage({ key: panel, message: ThreadPanelMessage.GotWakeMenuMessage({ message: openWakeMenu(threadId) }) })),
})

/** Hands the layout an open request as its own Message (the helper's command would need the layout's store). */
const OpenThreadPanel = Command.define('OpenThreadPanel', {
  args: { threadId: Schema.String, title: Schema.String, replace: Schema.Boolean, panel: Schema.String },
  messages: [Shell.Message.GotPanelsMessage],
  execute: ({ threadId, title, replace, panel }: { readonly threadId: string; readonly title: string; readonly replace: boolean; readonly panel: string }) =>
    Effect.succeed(
      Shell.Message.GotPanelsMessage({
        message: LayoutMessage.OpenedPanel({
          kind: shellKinds.thread,
          params: { threadId },
          ...(title === '' ? {} : { title }),
          replace,
          ...(panel === '' ? {} : { panel }),
        }),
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
    { request: Schema.NullOr(ThreadPanelRequest) },
    {
      modelToDependencies: model => ({ request: model.threadPanelRequest }),
      dependenciesToStream: ({ request }) => (request === null ? Stream.empty : Stream.make(Shell.Message.RequestedThreadPanel({ request }))),
    },
  ),
  install: Subscription.persistentEntry(Stream.map(installEvents, event => Shell.Message.ChangedInstall({ event }))),
  // The layout opened, closed, retargeted or focused a thread tab: the live panels follow it (`syncThreads`).
  threadPanels: entry(
    { due: Schema.String },
    {
      modelToDependencies: model => ({ due: threadSyncDue(model) }),
      dependenciesToStream: ({ due }) => (due === '' ? Stream.empty : Stream.make(Shell.Message.SyncedThreadPanels())),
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

const IconStyle = ButtonStyles.icon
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
    // A plugin's status control is a target like the shell's own: 44 px wherever the pointer is a finger.
    '& :is(button, a, [role="button"])': { minHeight: '32px' },
    touch: { '& :is(button, a, [role="button"])': { minWidth: '44px', minHeight: '44px' } },
    phone: { '& :is(button, a, [role="button"])': { minWidth: '44px', minHeight: '44px' } },
  }),
  sidebarSlot: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, paddingInline: 1, paddingBlock: 1 }),
  // The agent/model choice reads as a quiet control: an icon and the model's name, a surface only on hover or open.
  chip: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 0.75,
    minWidth: 0,
    maxWidth: '240px',
    height: '28px',
    paddingInline: 1,
    borderWidth: 0,
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'sm',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    '&[aria-expanded="true"], &[aria-expanded="true"]:hover': { backgroundColor: 'bg-active', color: 'fg' },
    phone: { height: '44px', maxWidth: '160px' },
  }),
  chipLabel: css.class({ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }),
  headerButton: css.class({ width: '30px', minWidth: '30px', height: '30px', minHeight: '30px', padding: 0 }),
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
      children.threadList.view(model, h, { activeId: currentThreadId(model) }),
      filled(shellSlots.sidebar) ? h.div([h.Class(styles.sidebarSlot)], [sidebarSlot(model, h, { slot: { name: shellSlots.sidebar, input: {} } })]) : null,
      // Plugin status items (`statusbar.items`): one quiet row above the footer, wrapping when crowded.
      filled(shellSlots.statusbar)
        ? h.div([h.Class(styles.statusRow), h.DataAttribute('statusbar', '')], [statusSlot(model, h, { slot: { name: shellSlots.statusbar, input: {} } })])
        : null,
      h.div(
        [h.Class(styles.sidebarFoot)],
        [
          boardLauncher(Surface.read(BacklogSurface, model).backlog, h, Shell.Message.GotBacklogMessage({ message: BacklogMessage.Opened() })),
          shell.installable
            ? Button.view(
                {
                  label: 'Install',
                  icon: icon('install', h),
                  style: IconStyle,
                  onClick: Shell.Message.PressedInstall(),
                  attributes: { button: [h.Id('install-app'), h.Title('Install maocode as an app')] },
                },
                h,
              )
            : null,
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

/**
 * What the shell draws into one thread panel: the drawer button (phone), the model chip, budgets, plugin slots, the
 * palette button, the first-run checklist and plugin cards. The rest of the panel is its own (`thread-panel.ts`).
 */
const threadInputs = (model: Model, h: HtmlBuilder<Message>, item: ThreadPanelModel) => {
  const { threadView } = item
  const threadId = threadView.threadId
  const chipLabel = threadView.agent.model !== '' ? threadView.agent.model : threadView.agent.id !== '' ? threadView.agent.id : 'Choose model'
  return {
    lead: () =>
      Button.view(
        {
          label: 'Threads',
          icon: icon('panel', h),
          style: IconStyle,
          onClick: Shell.Message.ToggledSidebar(),
          attributes: { button: [h.Id(scopedId('open-sidebar')), h.Class(styles.drawerOnly), h.AriaExpanded(model.sidebarOpen), h.AriaControls('sidebar')] },
        },
        h,
      ),
    chip: () =>
      h.button(
        [
          h.Id(scopedId('model-chip')),
          h.Class(styles.chip),
          h.Title(
            `Agent ${threadView.agent.id === '' ? 'default' : threadView.agent.id}, model ${threadView.agent.model === '' ? 'default' : threadView.agent.model}`,
          ),
          h.AriaExpanded(model.picker.open),
          h.AriaHasPopup('dialog'),
          h.AriaControls('model-picker'),
          h.OnClick(Shell.Message.ToggledPicker()),
        ],
        [icon('model', h, 'sm'), h.span([h.Class(styles.chipLabel)], [chipLabel])],
      ),
    budget: () => budgetIndicator(Surface.read(BudgetsSurface, model).budgets, threadId, h),
    // Plugin header actions (`thread.header.actions`), ordered by their before/after.
    headerSlot: () =>
      threadId === ''
        ? null
        : slotIn(`thread-header-slot:${item.threadView.threadId}`)(model, h, { slot: { name: threadHeaderSlot, input: { threadId }, key: threadId } }),
    commands: () =>
      Button.view(
        {
          label: 'Commands',
          icon: icon('search', h),
          style: IconStyle,
          onClick: Shell.Message.OpenedPalette(),
          attributes: { button: [h.Id(scopedId('open-palette')), h.Class(styles.headerButton)] },
        },
        h,
      ),
    // The first-run checklist sits on the empty page until setup is done or skipped.
    onboarding: () => (threadId === '' ? children.onboarding.view(model, h) : null),
    toolCard: (row: { readonly tool: string; readonly callId: string }) =>
      filled(shellSlots.toolCard(row.tool))
        ? slotIn(`timeline-card-slot:${row.callId}`)(model, h, {
            slot: { name: shellSlots.toolCard(row.tool), input: { threadId, callId: row.callId }, key: row.callId },
          })
        : h.span([], []),
    accessories: () =>
      filled(shellSlots.composer)
        ? slotIn(`composer-accessories-slot:${threadId}`)(model, h, { slot: { name: shellSlots.composer, input: { threadId }, key: threadId } })
        : null,
  }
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

const panelPadding = css.class({ boxSizing: 'border-box', height: '100%', overflowY: 'auto', padding: 3, phone: { padding: 2 } })

/** A thread tab's live title: its panel's thread, else the list's, else what the tab was opened with. */
const panelTitle = (model: Model, panel: Panel): string | undefined => {
  if (panel.kind !== shellKinds.thread) return undefined
  const threadId = threadOf(panel)
  if (threadId === '') return 'New thread'
  const shown = model.threads[panel.id]?.threadView
  if (shown !== undefined && shown.threadId === threadId && shown.title !== '') return shown.title
  return model.threadList.threads.find(thread => thread.id === threadId)?.title ?? panel.title
}

/** Draws the shell's panel kinds; a plugin's kind with a hosted body never reaches here. */
const panelView = (model: Model, h: HtmlBuilder<Message>, panel: Panel): Html => {
  if (panel.kind === shellKinds.thread) {
    const item = model.threads[panel.id]
    // The moment between a tab opening and its live panel joining (one update): an empty panel, not a flash of another.
    if (item === undefined) return h.div([h.Class(panelPadding), h.AriaBusy(true)], [])
    const plain = model.currentPanel === '' ? panel.id : model.currentPanel
    return withIdScope(panel.id === plain ? '' : panel.id, () => children.threads.view(model, h, panel.id, threadInputs(model, h, item)))
  }
  const titles = Object.fromEntries(model.threadList.threads.map(thread => [thread.id, thread.title]))
  if (panel.kind === shellKinds.usage) return h.div([h.Class(panelPadding)], [children.usage.view(model, h, { titles })])
  if (panel.kind === shellKinds.traces) return h.div([h.Class(panelPadding)], [children.traces.view(model, h)])
  return h.p([h.Class(panelPadding)], [`No view for the ${panel.kind} panel: enable the plugin that provides it, or close this tab.`])
}

const settingsSlot = children.panels.viewIn('settings-sections-slot')
const sidebarSlot = children.panels.viewIn('sidebar-sections-slot')
const statusSlot = children.panels.viewIn('statusbar-items-slot')
const paletteSlot = children.panels.viewIn('palette-actions-slot')

const slotViews = new Map<string, ReturnType<typeof children.panels.viewIn>>()
/** The layout placed again under its own slot id: two thread panels each draw their header and composer slots. */
const slotIn = (slot: string) => {
  const known = slotViews.get(slot)
  if (known !== undefined) return known
  const placed = children.panels.viewIn(slot)
  slotViews.set(slot, placed)
  return placed
}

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

const view = (model: Model, h: HtmlBuilder<Message>): Document => {
  const item = current(model)
  const empty = item === undefined || item.threadView.threadId === ''
  const pending = item?.runControl.pendingApproval ?? null
  const runId = item?.runControl.runId ?? ''
  const review = item?.reviewCard.review ?? null
  const paletteContext = {
    threadId: item?.threadView.threadId ?? '',
    runId,
    busy: item?.threadView.busy ?? false,
    pendingApproval: pending === null || runId === '' ? null : { runId, approval: pending.key },
    pendingReview: review?.status === 'pending' ? { reviewId: review.id } : null,
    heldBudgets: Surface.read(BudgetsSurface, model).budgets.statuses.flatMap(status =>
      status.held.length === 0 ? [] : [{ budgetId: status.id, runs: status.held.length }],
    ),
  }
  return {
    title: empty ? 'maocode' : `${item.threadView.title} · maocode`,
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
            selected: { agentId: item?.threadView.agent.id ?? '', model: item?.threadView.agent.model ?? '' },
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

/** Shows a thread in the focused thread tab (`''` is the new-thread page); an unused new-thread model choice is dropped. */
const openThreadFrom = (model: Model, threadId: string, title: string): Model => {
  const { [newThreadChoiceKey]: _discarded, ...choices } = model.agentChoices
  return {
    ...model,
    sidebarOpen: false,
    threadPanelRequest: { threadId, title, newTab: false, panel: '' },
    palette: paletteInitial,
    paletteRequest: null,
    picker: pickerInitial,
    agentChoices: choices,
  }
}

const closePalette = (model: Model) => ({
  model: { ...model, palette: paletteInitial },
  commands: [MoveFocus({ selector: inCurrent(model, '#message-draft') })],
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
    threadSync: {},
    currentPanel: '',
    runFollow: {},
    installable: false,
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
      RequestedThreadPanel: ({ request }) => ({
        model: { ...model, threadPanelRequest: null },
        commands: [OpenThreadPanel({ threadId: request.threadId, title: request.title, replace: !request.newTab, panel: request.panel })],
      }),
      SyncedThreadPanels: () => syncThreads(model),
      ChangedInstall: ({ event }) => ({ model: { ...model, installable: event === 'available' } }),
      PressedInstall: () => ({ model: { ...model, installable: false }, commands: [PromptInstall()] }),
      AnsweredInstall: ({ outcome }) => ({ model: { ...model, installable: outcome === 'unavailable' ? false : model.installable } }),
      OpenedSettings: () => children.settings.helpers.open()({ ...model, sidebarOpen: false }),
      ToggledPicker: () =>
        model.picker.open
          ? { model: { ...model, picker: pickerInitial }, commands: [MoveFocus({ selector: inCurrent(model, '#model-chip') })] }
          : { model: { ...model, picker: { ...pickerInitial, open: true, loading: true } }, commands: [MoveFocus({ selector: '#picker-search' })] },
      ClosedPicker: () => ({ model: { ...model, picker: pickerInitial }, commands: [MoveFocus({ selector: inCurrent(model, '#model-chip') })] }),
      PickerTyped: ({ value }) => ({ model: { ...model, picker: { ...model.picker, query: value, active: '' } } }),
      PickerMoved: ({ key }) => ({ model: { ...model, picker: { ...model.picker, active: key } } }),
      PickerCatalog: ({ agents, models }) => ({ model: { ...model, picker: { ...model.picker, agents, models, loading: false, error: '' } } }),
      PickerFailed: ({ message }) => ({ model: { ...model, picker: { ...model.picker, loading: false, error: message } } }),
      PickerRan: ({ key }) => {
        const row = Picker.rows(model.picker).find(candidate => candidate.key === key)
        if (row === undefined || !row.available) return { model }
        const item = current(model)
        const picked = Picker.choiceOfRow(row, item?.threadView.agent.id ?? '')
        const choice = { id: picked.agentId, model: picked.model }
        const threadId = item?.threadView.threadId ?? ''
        const choiceKey = threadId === '' ? newThreadChoiceKey : threadId
        const threads =
          item === undefined ? model.threads : { ...model.threads, [model.currentPanel]: { ...item, threadView: { ...item.threadView, agent: choice } } }
        return {
          model: { ...model, picker: pickerInitial, threads, agentChoices: { ...model.agentChoices, [choiceKey]: choice } },
          commands: [MoveFocus({ selector: inCurrent(model, '#model-chip') })],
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
            ? { model: { ...model, picker: pickerInitial }, commands: [MoveFocus({ selector: inCurrent(model, '#model-chip') })] }
            : { model },
      PaletteTyped: ({ value }) => ({
        model: { ...model, palette: { ...model.palette, query: value, active: '', hits: [], loading: value.trim() !== '', error: '' } },
      }),
      PaletteMoved: ({ key }) => ({ model: { ...model, palette: { ...model.palette, active: key } } }),
      PaletteFoundHits: ({ hits }) => ({ model: { ...model, palette: { ...model.palette, hits, loading: false, error: '' } } }),
      PaletteAnswered: () => ({
        model: { ...model, palette: paletteInitial, paletteRequest: null },
        commands: [MoveFocus({ selector: inCurrent(model, '#message-draft') })],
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
          case 'WakeMe':
            return {
              model: { ...model, palette: paletteInitial },
              commands: [OpenWakeMenu({ panel: model.currentPanel, threadId: action.threadId })],
            }
          case 'Approve':
          case 'Reject':
          case 'Interrupt':
          case 'AcceptReview':
          case 'RejectReview':
          case 'ResumeBudget':
            return {
              model: { ...model, paletteRequest: action, palette: { ...model.palette, answering: true, error: '' } },
            }
          case 'NewThread':
            return { model: openThreadFrom(model, '', ''), commands: [MoveFocus({ selector: inCurrent(model, '#message-draft') })] }
          case 'SwitchThread':
            return { model: openThreadFrom(model, action.threadId, action.title), commands: [MoveFocus({ selector: inCurrent(model, '#message-draft') })] }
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

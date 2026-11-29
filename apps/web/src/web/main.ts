import { AgentInfo, agentsList } from '@maocode/agent-loop/contracts'
import { ModelInfo, modelsList } from '@maocode/models/contracts'
import { ThreadSearchHit, threadsList, threadsSearch, threadsWatch } from '@maocode/threads/contracts'
import * as UiDialog from '@foldkit/ui/dialog'
import { Duration, Effect, Match, Option, Schema, Stream } from 'effect'
import { Command, Mount, Subscription } from 'foldkit'
import * as Dom from 'foldkit/dom'
import type { Document, Html, HtmlBuilder } from 'foldkit/html'
import { Bundle } from 'foldkit-bundle'
import { Bundles, Button, Dialog, Recipes } from 'foldkit-mixins-ui'
import { Module, Surface } from 'foldkit-surface'
import { classes, phoneTargets, settingsNote, settingsPanel, srOnly, truncate } from './design/common.ts'
import { css } from './design/css.ts'
import { describeError } from './errors.ts'
import { islands } from './effect-ui/islands.ts'
import { icon } from './icons.ts'
import { KernelClient } from './kernel-client.ts'
import { IslandHost } from './views/island-host.ts'
import { loadSettingsSectionsAtBoot, Message as SettingsSectionsMessage, SettingsSections } from './views/settings-sections.ts'
import { loadShellActions, loadedShellActions, PaletteAction, paletteInitial, PaletteState, paletteView } from './views/palette.ts'
import { loadedPaletteTools, loadPaletteTools, PaletteTool, toolFormFor, ToolResult } from './views/palette-tools.ts'
import { Picker, pickerInitial, PickerState, pickerView } from './views/picker.ts'
import { ConfigView, Message as ConfigMessage } from './views/config.ts'
import { Onboarding } from './views/onboarding.ts'
import { PluginManager, Message as PluginManagerMessage } from './views/plugin-manager.ts'
import { Plugins } from './views/plugins.ts'
import { maxPending } from './views/attachments.ts'
import { ThreadList, Message as ThreadListMessage } from './views/thread-list.ts'
import { Usage } from './views/usage.ts'
import { Accounts } from './views/accounts.ts'
import { Harnesses } from './views/harnesses.ts'
import { Traces } from './views/traces.ts'
import { budgetIndicator, Budgets } from './views/budgets.ts'
import { Backlog, boardLauncher, Message as BacklogMessage } from './views/backlog.ts'
import { ButtonStyles } from './ui/button.ts'
import { scopedId, withIdScope } from './id-scope.ts'
import { installEvents, promptInstall } from './install.ts'
import { showThread, ThreadPanel, type ThreadPanelModel } from './thread-panel.ts'
import { type Layout, LayoutStore, Message as LayoutMessage, Params } from '@maocode/docklayout'
import type { Panel } from '@maocode/docklayout'
import { EmptyActions, ThreadPanelRequest } from './empty-actions.ts'
import { placeable } from './views/lazy-bundle.ts'
import { Panels, registry, shellKinds, threadHeaderSlot, threadOf } from './layout.ts'
import { Message as ThemeMessage, painted, Theme } from './views/theme.ts'
import { Message as ProfilesMessage, ProfileLook, Profiles } from './views/profiles.ts'
import { Shortcuts } from './views/shortcuts.ts'
import { modeLabels, PageTheme } from './theme.ts'
import { viewer } from './viewer.ts'
import type { Url } from 'foldkit/url'
import { UrlRequest } from 'foldkit/navigation'
import { PageUrl, type PageUrlState } from './url-state.ts'

/** The key the per-thread agent choices use for a thread that does not exist yet. */
const newThreadChoiceKey = 'new'

const DraftPanelRequest = Schema.Struct({ draftId: Schema.String, title: Schema.String })

/**
 * The shell: the connection the page holds, the layout's own state, the command palette, and the UI contributions it
 * places. The picker and the palette are shell chrome, so their writes reach the placed views through the shell.
 */
const ShellBase = Bundle.compose({
  status: Schema.String,
  webmcpRequested: Schema.Boolean,
  webmcpPairing: Schema.NullOr(Schema.Struct({ id: Schema.String, origin: Schema.String, participant: Schema.String })),
  webmcpError: Schema.String,
  /** The thread drawer on a phone; the sidebar is always shown on a wide screen. */
  sidebarOpen: Schema.Boolean,
  settingsTab: Schema.String,
  /** The agent and model each thread runs with, chosen in the picker; absent means the installation default. */
  agentChoices: Schema.Record(Schema.String, Schema.Struct({ id: Schema.String, model: Schema.String })),
  palette: PaletteState,
  /** The kernel write a palette row asked for; a subscription runs it once and reports back. */
  paletteRequest: Schema.NullOr(PaletteAction),
  /** The shell action a palette row ran (`shell-actions.ts`); a subscription dispatches its Messages once. */
  pageRun: Schema.NullOr(Schema.Struct({ name: Schema.String, input: Schema.Json })),
  picker: PickerState,
  /**
   * The thread the panels should show, asked for by the update (a sidebar pick, a new or forked thread); a
   * subscription hands it to the layout once. `newTab` opens a tab beside the focused one instead of retargeting it;
   * `panel` retargets that thread tab (a panel showing the thread it just created).
   */
  threadPanelRequest: Schema.NullOr(ThreadPanelRequest),
  /** A shared draft to open in its panel (a message shared as a draft); a subscription hands it to the layout once. */
  draftPanelRequest: Schema.NullOr(DraftPanelRequest),
  /** The thread each thread tab showed when the live panels were last matched to the layout, by panel id. */
  threadSync: Schema.Record(Schema.String, Schema.String),
  /** The thread tab the shell's chrome (picker, palette, page title) acts on: the focused one, else the last focused. */
  currentPanel: Schema.String,
  /** A run the next panel showing that thread follows (a handoff's), by thread id. */
  runFollow: Schema.Record(Schema.String, Schema.String),
  /** The browser offers to install the app (PWA): the sidebar shows Install until it is installed or dismissed. */
  installable: Schema.Boolean,
  /** The enabled plugins (`plugins.list`, read again with every generation): a plugin's launcher shows only while it is on. */
  enabledPlugins: Schema.Array(Schema.String),
  /** The Settings dialog fills the window (its Expand action), like VS Code's settings editor. */
  settingsExpanded: Schema.Boolean,
  /** The thread whose tab should close (it was archived): a subscription hands it to the update once. */
  closedThread: Schema.NullOr(Schema.String),
  /**
   * The titles the shell names threads by (`threads.list`, kept current with `threads.watch`): its rows are an island's
   * now, so the phone drawer, a tab's title and the palette's hints read them from here (`plans/30-effect-ui.md` 3).
   */
  threadTitles: Schema.Array(Schema.Struct({ threadId: Schema.String, title: Schema.String })),
})
  .pipe(
    Bundle.withMessages({
      ReceivedStatus: { status: Schema.String },
      WebMcpPairRequested: {},
      WebMcpPaired: { id: Schema.String, origin: Schema.String, participant: Schema.String },
      WebMcpPairEnded: { error: Schema.String },
      ToggledSidebar: {},
      ClosedSidebar: {},
      OpenedNotificationInbox: {},
      OpenedSettings: {},
      /** Settings leaves its dialog and becomes a panel (a tab that splits, moves and docks). */
      OpenedSettingsTab: {},
      ToggledSettingsSize: {},
      /** Close the tab showing the thread a subscription names (the archived one). */
      ClosedThreadTab: { thread: Schema.String },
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
      LoadedShellActions: {},
      FinishedPageRun: { error: Schema.String },
      MovedFocus: {},
      /** The browser landed on another URL (Back, Forward, a pasted link, a reload): the URL is what the page shows. */
      /** The browser landed on another URL: its search, which  decodes. */
      ChangedUrl: { search: Schema.String },
      /** A link the page was asked to open: an internal one is a URL the page follows. */
      RequestedUrl: { external: Schema.Boolean, search: Schema.String },
      RequestedThreadPanel: { request: ThreadPanelRequest },
      RequestedDraftPanel: { request: DraftPanelRequest },
      SyncedThreadPanels: {},
      ReceivedThreadTitles: { threads: Schema.Array(Schema.Struct({ threadId: Schema.String, title: Schema.String })) },
      LoadedPluginUi: { entries: Schema.Int, enabled: Schema.Array(Schema.String) },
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
        // A message shared as a draft: its draft opens in a panel beside the thread.
        if (out._tag === 'OpenDraft') return { model: { ...model, draftPanelRequest: { draftId: out.draftId, title: out.title } } }
        // `/` in the composer: the command list the Commands chip and ⌘K open. Its own field takes the focus when it
        // mounts, so this asks for the open state alone (a command naming a Shell message here made the Shell's type
        // reference itself, TS7022).
        if (out._tag === 'PaletteAsked') return { model: { ...model, picker: pickerInitial, palette: { ...paletteInitial, open: true } } }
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
        // An archived thread's tab closes (QA #13): it is read-only now, so an open tab would only offer dead actions.
        if (out._tag === 'ArchivedThread') return { model: { ...model, closedThread: out.threadId } }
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
    // Before the views whose empty-state action opens a thread: the handler closes this dialog over the page it opens.
    Bundle.withChild('settings', Bundles.Dialog, { args: { id: 'settings' }, onOut: Bundle.ignore }),
    Bundle.withChild('plugins', Plugins, {
      // Its empty list's "Install a plugin" opens the manager's Install form, which sits in the same Settings tab.
      onOut: () => model => ({ model: EmptyActions.openPluginInstall(model) }),
    }),
    Bundle.withChild('onboarding', Onboarding, { memo: false }),
    // The `?` sheet: its own chunk, drawn over the page while open (`views/shortcuts.ts`).
    Bundle.withChild('shortcuts', Shortcuts, { memo: false }),
    Bundle.withChild('usage', Usage, {
      // Its empty tables' "Start a thread" opens the new-thread page, as the sidebar's New thread does; Settings, which
      // may hold this view as a tab, closes over the page instead of covering it.
      onOut: () => model => ({ model: EmptyActions.startThreadPage(model) }),
    }),
    Bundle.withChild('traces', Traces, {
      // Its empty list's "Start a thread" is the same next action: a thread is what puts a trace in it.
      memo: false,
      onOut: () => model => ({ model: EmptyActions.startThreadPage(model) }),
    }),
    Bundle.withChild('budgets', Budgets),
    Bundle.withChild('backlog', Backlog),
    Bundle.withChild('theme', Theme),
    Bundle.withChild('profiles', Profiles),
    Bundle.withChild('accounts', Accounts),
    Bundle.withChild('harnesses', Harnesses),
    // The main area: panels (the thread, usage, traces, plugin kinds) in a layout the user splits, tabs and saves.
    Bundle.withServices<LayoutStore | KernelClient>(),
    Bundle.withChild('panels', placeable(Panels)),
    Bundle.withChild('islandHost', IslandHost),
    // The vertical section list of the Settings dialog and panel: its grouping, filter and phone push load with the
    // settings chunk, so the page pays for them only when Settings opens.
    Bundle.withChild('settingsSections', SettingsSections, {
      onOut: out => model => ({ model: { ...model, settingsTab: out.value } }),
    }),
  )
/**
 * The island host's one upward event opens the panel it names. Configured once the Shell's Model exists: a child's
 * `onOut` is typed by the parent's Messages as they stand at that step, and a command whose Message came from the
 * Shell's own composition made the Shell's type reference itself (`TS7022`).
 */
const Shell = ShellBase.pipe(Bundle.configure('islandHost', { onOut: out => model => ({ model, commands: [OpenedIslandPanel(out)] }) }))
type Model = typeof Shell.Model.Type
type Message = typeof Shell.Message.Type
/** For the WebMCP bridge (`page-agent.ts`, `page-actions.ts`), which reads the Model and sends the shell's Messages. */
export type { Model as ShellModel, Message as ShellMessage }
export type ShellMessages = typeof Shell.Message

export const App = Surface.application({ Model: Shell.Model, Message: Shell.Message })

const ShellSurface = App.surface('Shell', {
  model: ({ model }) => ({
    status: model.status,
    sidebarOpen: model.sidebarOpen,
    settingsTab: model.settingsTab,
    agentChoices: model.agentChoices,
    palette: model.palette,
    paletteRequest: model.paletteRequest,
    pageRun: model.pageRun,
    picker: model.picker,
    installable: model.installable,
    enabledPlugins: model.enabledPlugins,
    settingsExpanded: model.settingsExpanded,
  }),
  messages: [
    Shell.Message.ReceivedStatus,
    Shell.Message.ChangedInstall,
    Shell.Message.PressedInstall,
    Shell.Message.AnsweredInstall,
    Shell.Message.ToggledSidebar,
    Shell.Message.ClosedSidebar,
    Shell.Message.OpenedSettings,
    Shell.Message.OpenedSettingsTab,
    Shell.Message.ToggledSettingsSize,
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
    Shell.Message.LoadedShellActions,
    Shell.Message.FinishedPageRun,
    Shell.Message.MovedFocus,
    Shell.Message.ChangedUrl,
    Shell.Message.RequestedUrl,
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

const ProfilesSurface = App.surface('Profiles', {
  model: ({ model }) => ({ profiles: model.profiles }),
  messages: [Shell.Message.GotProfilesMessage],
})

const ThemeSurface = App.surface('Theme', {
  model: ({ model }) => ({ theme: model.theme }),
  messages: [Shell.Message.GotThemeMessage],
})

const SettingsSurface = App.surface('Settings', {
  model: ({ model }) => ({ settings: model.settings }),
  messages: [Shell.Message.GotSettingsMessage, Shell.Message.GotSettingsSectionsMessage],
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
  ThemeSurface,
  ProfilesSurface,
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

/** Hands the layout an open request as its own Message (the helper's command would need the layout's store). */
/** Opens a shared draft's panel (the `draft` kind the drafts plugin's UI registers), or focuses it when open. */
const OpenDraftPanel = Command.define('OpenDraftPanel', {
  args: { draftId: Schema.String, title: Schema.String },
  messages: [Shell.Message.GotPanelsMessage],
  execute: ({ draftId, title }: { readonly draftId: string; readonly title: string }) =>
    Effect.succeed(Shell.Message.GotPanelsMessage({ message: LayoutMessage.OpenedPanel({ kind: 'draft', params: { draftId, title }, title }) })),
})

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

/** Settings reads its sections when it opens, not at boot: a page that never opens it fetches neither their bodies nor
 * their contracts, and an open always shows fresh values.
 */
const LoadSettings = Command.define('LoadSettings', {
  messages: [Shell.Message.GotConfigMessage],
  execute: Effect.succeed(Shell.Message.GotConfigMessage({ message: ConfigMessage.Load() })),
})
const LoadPluginManager = Command.define('LoadPluginManager', {
  messages: [Shell.Message.GotPluginManagerMessage],
  execute: Effect.succeed(Shell.Message.GotPluginManagerMessage({ message: PluginManagerMessage.Load() })),
})

const LoadProfiles = Command.define('LoadProfiles', {
  messages: [Shell.Message.GotProfilesMessage],
  execute: Effect.succeed(Shell.Message.GotProfilesMessage({ message: ProfilesMessage.Load() })),
})

const presetKey = 'maocode.profile-layout'
/** Whether this browser has not applied the profile's preset yet; marks it applied. */
const presetDue = (profile: string, layout: string): boolean => {
  const marker = `${profile}:${layout}`
  try {
    if (globalThis.localStorage.getItem(presetKey) === marker) return false
    globalThis.localStorage.setItem(presetKey, marker)
  } catch {
    // No storage: apply it every load rather than never.
  }
  return true
}

/** Closes one tab (its group keeps its other tabs, and the layout's own rule picks the next one). */
const CloseThreadTab = Command.define('CloseThreadTab', {
  args: { panel: Schema.String },
  messages: [ShellBase.Message.GotPanelsMessage],
  execute: ({ panel }: { readonly panel: string }) => Effect.succeed(ShellBase.Message.GotPanelsMessage({ message: LayoutMessage.ClosedTab({ panel }) })),
})

/** Shows the tab a URL names when that tab is not a thread: the browser's Back and Forward land on it as it is. */
const FollowUrlPanel = Command.define('FollowUrlPanel', {
  args: { panel: Schema.String },
  messages: [ShellBase.Message.GotPanelsMessage],
  execute: ({ panel }: { readonly panel: string }) => Effect.succeed(ShellBase.Message.GotPanelsMessage({ message: LayoutMessage.ActivatedTab({ panel }) })),
})

/** Opens the panel an island asked for: the shell's members are the only place that knows the layout. */
const OpenedIslandPanel = Command.define('OpenedIslandPanel', {
  args: { kind: Schema.String, params: Params },
  messages: [ShellBase.Message.GotPanelsMessage],
  execute: ({ kind, params }: { readonly kind: string; readonly params: Params }) =>
    Effect.succeed(ShellBase.Message.GotPanelsMessage({ message: LayoutMessage.OpenedPanel({ kind, params }) })),
})

/** Settings as a panel (one at most): opened from the dialog's "Open as tab", focused when it is already a tab. */
const OpenSettingsPanel = Command.define('OpenSettingsPanel', {
  messages: [Shell.Message.GotPanelsMessage],
  execute: Effect.succeed(Shell.Message.GotPanelsMessage({ message: LayoutMessage.OpenedPanel({ kind: shellKinds.settings, params: {} }) })),
})

/**
 * Opens Settings and reads its sections: the dialog, or the Settings tab when it is one already (VS Code's settings
 * editor: a dialog first, "Open as tab" from there).
 */
const openSettings = (model: Model) => {
  if (Object.values(model.panels.layout.panels).some(panel => panel.kind === shellKinds.settings))
    return { model, commands: [OpenSettingsPanel(), LoadSettings(), LoadPluginManager()] }
  const opened = children.settings.helpers.open()(model)
  return { model: opened.model, commands: [...(opened.commands ?? []), LoadSettings(), LoadPluginManager()] }
}

/** Whether Settings is showing: its dialog, or the layout tab it became ("Open as tab"). */
const settingsShowing = (model: Model): boolean =>
  Surface.read(SettingsSurface, model).settings.isOpen || Object.values(model.panels.layout.panels).some(panel => panel.kind === shellKinds.settings)

/**
 * The focused thread and panel as the model holds them: a thread a panel just created lives in its view before the
 * layout's params catch up, so the view is the truth here and the params are the fallback.
 */
const focusedUrlState = (model: Model): Pick<PageUrlState, 'thread' | 'panel'> => {
  const focused = focusedPanel(model.panels.layout)
  if (focused === undefined) return { thread: '', panel: '' }
  return { thread: model.threads[focused.id]?.threadView.threadId || threadOf(focused), panel: focused.id }
}

/** What the URL named when the page booted: that state is not a navigation step of its own, so it is written with `replace`. */
const bootUrl = PageUrl.read()

/** The place the page shows: the focused thread and tab, and the Settings section it holds (`''` when Settings is shut). */
type Place = Pick<PageUrlState, 'thread' | 'panel' | 'settings'>

/** The place the URL last named, as the page wrote it: where a step the person takes starts from. */
let writtenPlace: Place = { thread: bootUrl.thread, panel: bootUrl.panel, settings: bootUrl.settings }

/** Whether this page has written the place yet: the first write lands where the page booted, never as a new step. */
let wrotePlace = false

/**
 * Writes the place the page shows to the address bar. A place the person opens, closes or switches to — a thread, a tab,
 * Settings, the section it shows — is one history entry, so Back returns to the view they were on instead of leaving the
 * app. Two things are not a step of their own: a step the browser took (`Back`, `Forward`, a link), which the page only
 * catches up with (the URL names a tab this device has since closed, and the layout mints the id it shows it in), and
 * closing Settings, which drops its parameter where it stands. The address bar itself says which is which: it still
 * names the place the page came from when the person moved, and already names the place the page is going to when the
 * browser did. The subscription only hands over a restored layout, so the empty Model of a boot never writes, and the
 * first write replaces the URL the page booted on.
 */
const writePlace = (state: Place): void => {
  const named = PageUrl.read()
  const browserMoved = named.thread !== writtenPlace.thread || named.panel !== writtenPlace.panel || named.settings !== writtenPlace.settings
  const placeMoved = state.thread !== writtenPlace.thread || state.panel !== writtenPlace.panel
  const settingsDropped = state.settings === '' && writtenPlace.settings !== ''
  const mode = !wrotePlace || browserMoved || (settingsDropped && !placeMoved) ? 'replace' : 'push'
  wrotePlace = true
  writtenPlace = { thread: state.thread, panel: state.panel, settings: state.settings }
  PageUrl.write(
    {
      thread: state.thread === '' ? null : state.thread,
      panel: state.panel === '' ? null : state.panel,
      settings: state.settings === '' ? null : state.settings,
    },
    mode,
  )
}

/**
 * A URL the browser landed on (Back, Forward, a pasted link, a reload) becomes the page's state: the focused thread and
 * panel through the layout, the Settings section through its dialog or its tab, and the list's search, sort and filter
 * through its own Message. Nothing here writes the URL back — the URL is what the page follows.
 */
const appliedUrl = (previous: Model, state: PageUrlState) => {
  const model = { ...previous, backlog: { ...previous.backlog, open: state.board } }
  const shown = focusedUrlState(model)
  const named = state.panel === '' ? undefined : model.panels.layout.panels[state.panel]
  const commands: Array<Command.Command<Message, never, LayoutStore | KernelClient>> = []
  // The layout follows the URL: the thread it names (opened, focused, or the focused tab retargeted to the new-thread
  // page when it names none), or the tab it names. A tab of another kind is shown where it is — a Forward onto the
  // Usage or Traces tab is that tab, not a thread — and a panel id this device has no tab for (a link from another
  // device, a tab closed since) leaves the view alone instead of opening a blank thread tab for it.
  const differs = shown.thread !== state.thread || shown.panel !== state.panel
  const namesThread = state.thread !== '' || shown.thread !== '' || named !== undefined
  if (named !== undefined && named.kind !== shellKinds.thread) {
    if (shown.panel !== named.id) commands.push(FollowUrlPanel({ panel: named.id }))
  } else if (differs && namesThread) commands.push(OpenThreadPanel({ threadId: state.thread, title: '', replace: true, panel: state.panel }))
  if (state.settings === '') {
    if (!settingsShowing(model)) return { model: { ...model, settingsTab: 'general' }, commands }
    const closed = children.settings.helpers.close()(model)
    return { model: { ...closed.model, settingsTab: 'general' }, commands: [...commands, ...(closed.commands ?? [])] }
  }
  if (!settingsShowing(model)) {
    const opened = openSettings({ ...model, settingsTab: state.settings })
    return { model: opened.model, commands: [...commands, SettingsSectionsFiltered({ query: state.settingsQ }), ...opened.commands] }
  }
  return { model: { ...model, settingsTab: state.settings }, commands: [...commands, SettingsSectionsFiltered({ query: state.settingsQ })] }
}

/** The Settings list's filter, as the address bar names it: the shell hands it the child's own message. */
const SettingsSectionsFiltered = Command.define('SettingsSectionsFiltered', {
  args: { query: Schema.String },
  messages: [Shell.Message.GotSettingsSectionsMessage],
  execute: ({ query }: { readonly query: string }) =>
    Effect.succeed(Shell.Message.GotSettingsSectionsMessage({ message: SettingsSectionsMessage.UrlState({ value: query }) })),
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

const sameRun = (left: Model['pageRun'], right: Model['pageRun']) =>
  left === right || (left !== null && right !== null && left.name === right.name && JSON.stringify(left.input) === JSON.stringify(right.input))

const ownSubscriptions = Subscription.make<Model, Message, KernelClient>()(entry => ({
  status: Subscription.persistentEntry(
    Stream.unwrap(KernelClient.use(client => Effect.succeed(client.status))).pipe(
      Stream.map(status => Shell.Message.ReceivedStatus({ status })),
      Stream.catch(() => Stream.make(Shell.Message.ReceivedStatus({ status: 'closed' }))),
    ),
  ),
  // The titles the shell still needs once the list is an island: the phone drawer, a tab's title, the palette's hints.
  // Every `threads.watch` event reads the page again; a failed read keeps the titles it had.
  threadTitles: entry(
    { connected: Schema.Boolean },
    {
      modelToDependencies: model => ({ connected: model.status === 'connected' }),
      dependenciesToStream: ({ connected }) =>
        connected
          ? Stream.unwrap(
              KernelClient.use(client =>
                Effect.succeed(
                  client.stream(threadsWatch, {}).pipe(
                    Stream.mapEffect(() =>
                      client.invoke(threadsList, { limit: 200 }).pipe(
                        Effect.map(page =>
                          Shell.Message.ReceivedThreadTitles({
                            threads: page.threads.map(thread => ({ threadId: thread.id, title: thread.title })),
                          }),
                        ),
                        Effect.option,
                      ),
                    ),
                    // A failed read keeps the titles it had: nothing is sent, and the next event reads again.
                    Stream.flatMap(answered => Option.match(answered, { onNone: () => Stream.empty, onSome: message => Stream.make(message) })),
                    Stream.catch(() => Stream.empty),
                  ),
                ),
              ),
            )
          : Stream.empty,
    },
  ),
  // ⌘K / Ctrl-K anywhere, and Escape while an overlay or the phone drawer is open: the two keys the page answers outside
  // a field's own. The drawer's Escape is here, not only on the drawer: the focus may still be on the button that opened it.
  keys: entry(
    { paletteOpen: Schema.Boolean, pickerOpen: Schema.Boolean, sidebarOpen: Schema.Boolean },
    {
      modelToDependencies: model => ({ paletteOpen: model.palette.open, pickerOpen: model.picker.open, sidebarOpen: model.sidebarOpen }),
      dependenciesToStream: ({ paletteOpen, pickerOpen, sidebarOpen }) =>
        Dom.streamFromKeyBindings<Message>({
          bindings: [
            { keys: 'Mod+K', whileTyping: 'Allow', mapEvent: () => Shell.Message.PressedShortcut() },
            {
              keys: 'Escape',
              whileTyping: 'Allow',
              isEnabled: paletteOpen || pickerOpen || sidebarOpen,
              mapEvent: () => (paletteOpen || pickerOpen ? Shell.Message.DismissedOverlays() : Shell.Message.ClosedSidebar()),
            },
          ],
        }),
    },
  ),
  // Plugin UI (`ui.contributions`) registers once connected, after a reconnect and with every generation (a plugin
  // turned on or off elsewhere); the layout redraws on it.
  pluginUi: entry(
    { connected: Schema.Boolean },
    {
      modelToDependencies: model => ({ connected: model.status === 'connected' }),
      dependenciesToStream: ({ connected }) =>
        connected
          ? Stream.unwrap(KernelClient.use(client => Effect.succeed(client.generations))).pipe(
              Stream.mapEffect(() =>
                Effect.promise(() => import('./plugin-ui.ts')).pipe(
                  Effect.flatMap(module => module.loadPluginUi),
                  Effect.map(loaded => Shell.Message.LoadedPluginUi(loaded)),
                  Effect.orElseSucceed(() => Shell.Message.LoadedPluginUi({ entries: 0, enabled: [] })),
                ),
              ),
              Stream.catch(() => Stream.empty),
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
  // An archived thread's tab closes once: the list asks, the update finds the tab showing it.
  closedThread: entry(
    { thread: Schema.NullOr(Schema.String) },
    {
      modelToDependencies: model => ({ thread: model.closedThread }),
      dependenciesToStream: ({ thread }) => (thread === null ? Stream.empty : Stream.make(Shell.Message.ClosedThreadTab({ thread }))),
    },
  ),
  draftPanelRequest: entry(
    { request: Schema.NullOr(DraftPanelRequest) },
    {
      modelToDependencies: model => ({ request: model.draftPanelRequest }),
      dependenciesToStream: ({ request }) => (request === null ? Stream.empty : Stream.make(Shell.Message.RequestedDraftPanel({ request }))),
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
  // The place the page shows is what a link carries: the focused thread and tab, and the Settings section that place
  // holds. One write for the three, so opening a thread, a tab, Settings or a section is one history entry each and
  // never two; closing Settings drops its parameter where it stands. The layout has to have restored first: until then
  // the Model holds no panel and its empty state is not a navigation.
  placeUrl: entry(
    { restored: Schema.Boolean, thread: Schema.String, panel: Schema.String, settings: Schema.String },
    {
      modelToDependencies: model => ({ restored: model.panels.restored, ...focusedUrlState(model), settings: settingsShowing(model) ? model.settingsTab : '' }),
      dependenciesToStream: ({ restored, thread, panel, settings }) =>
        restored ? Stream.fromEffect(Effect.sync(() => writePlace({ thread, panel, settings }))).pipe(Stream.drain) : Stream.empty,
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
                const toolsBody = yield* loadPaletteTools
                const answer = yield* toolsBody.answer(client, request)
                if (answer._tag === 'Tool') return Shell.Message.PaletteToolAnswered({ result: answer.result })
                return answer._tag === 'State'
                  ? Shell.Message.PaletteAnswered({ state: answer.state })
                  : Shell.Message.PaletteFailed({ message: answer.message })
              }).pipe(Effect.catch(error => Effect.succeed(Shell.Message.PaletteFailed({ message: describeError(error) })))),
            ),
    },
  ),
  // The shell actions' chunk, fetched once right after boot: the palette lists them from the first ⌘K.
  shellActions: Subscription.persistentEntry(Stream.fromEffect(loadShellActions.pipe(Effect.as(Shell.Message.LoadedShellActions())))),
  // A palette row's shell action: its Messages go through this update as if clicked, then the run is cleared.
  pageRun: entry(
    { run: Schema.NullOr(Schema.Struct({ name: Schema.String, input: Schema.Json })), model: Shell.Model },
    {
      modelToDependencies: model => ({ run: model.pageRun, model }),
      keepAliveEquivalence: (left, right) => sameRun(left.run, right.run),
      dependenciesToStream: ({ run }, latest) =>
        run === null
          ? Stream.empty
          : Stream.fromEffect(
              loadShellActions.pipe(
                Effect.map((actions): ReadonlyArray<Message> => {
                  const action = actions.find(each => each.name === run.name)
                  const ran =
                    action === undefined
                      ? `${run.name} is not an action of this page; reload it`
                      : action.run({ m: Shell.Message, model: latest().model, correlationId: '', input: run.input })
                  return typeof ran === 'string' ? [Shell.Message.FinishedPageRun({ error: ran })] : [...ran, Shell.Message.FinishedPageRun({ error: '' })]
                }),
              ),
            ).pipe(Stream.flatMap(Stream.fromIterable)),
    },
  ),
  // Every open reads tools.list again, so an operation a plugin just exposed is an action without a page reload; the
  // first open fetches the form, call and render code (with `tools.list`'s contract), before any tool row is listed.
  paletteTools: entry(
    { open: Schema.Boolean },
    {
      modelToDependencies: model => ({ open: model.palette.open }),
      dependenciesToStream: ({ open }) =>
        open
          ? Stream.fromEffect(
              loadPaletteTools.pipe(
                Effect.flatMap(toolsBody => KernelClient.use(client => toolsBody.list(client))),
                Effect.map(tools => Shell.Message.PaletteToolsLoaded({ tools })),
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
  // The active profile's theme and layout preset: the theme repaints (the person's own pick still wins), the preset is
  // applied once per profile and preset on this browser, so a later change to the arrangement is not undone at reload.
  profileLook: entry(
    { look: ProfileLook },
    {
      modelToDependencies: model => ({ look: model.profiles.look }),
      dependenciesToStream: ({ look }) =>
        Stream.fromIterable<Message>([
          Shell.Message.GotThemeMessage({ message: ThemeMessage.ProfileAsked({ theme: look.theme }) }),
          ...(look.profile !== null && look.layout !== null && presetDue(look.profile, look.layout)
            ? [Shell.Message.GotPanelsMessage({ message: LayoutMessage.ChosePreset({ name: look.layout }) })]
            : []),
        ]),
    },
  ),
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
  // WebMCP (plugins/webmcp): while that plugin is on and the browser can take tools, agents get every exposed
  // operation and page action as a tool. The bridge is a lazy chunk; `on` alone restarts it, and it reads the newest
  // Model through `latest` and answers page actions with this update's own Messages.
  pageAgent: entry(
    { on: Schema.Boolean, model: Shell.Model },
    {
      modelToDependencies: model => ({ on: model.enabledPlugins.includes('webmcp') && model.status === 'connected' && model.webmcpRequested, model }),
      keepAliveEquivalence: (left, right) => left.on === right.on,
      dependenciesToStream: ({ on }, latest) =>
        on
          ? Stream.unwrap(
              Effect.promise(() => import('./page-agent.ts')).pipe(
                Effect.map(glue => glue.pageAgent({ messages: Shell.Message, model: () => latest().model })),
              ),
            )
          : Stream.empty,
    },
  ),
}))

const IconStyle = ButtonStyles.icon
const SettingsButtonStyle = ButtonStyles.ghost
const DialogStyle = Recipes.Dialog.style({ size: 'lg' })
const ExpandedDialogStyle = Recipes.Dialog.style({ size: 'full' })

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
  app: css.class({ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', height: '100dvh' }),
  drawerOnly: css.class({ display: 'none', phone: { display: 'inline-flex' } }),
  scrim: css.class({
    display: 'none',
    phone: { '[data-sidebar="open"] &': { position: 'fixed', inset: 0, zIndex: 10, display: 'block', backgroundColor: 'scrim' } },
  }),
  // The phone's app menu (Settings, Board, Install, theme, connection), a drawer from the left; the sidebars are docks.
  sidebar: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 0.5,
    minHeight: 0,
    backgroundColor: 'bg-sidebar',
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
  settingsButton: css.class({ flex: 1, minWidth: 0, justifyContent: 'flex-start' }),
  menuList: css.class({ display: 'flex', flexDirection: 'column', alignItems: 'stretch', gap: 0.5, padding: 1 }),
  railButton: css.class({ width: '40px', minWidth: '40px', height: '40px', minHeight: '40px', padding: 0, justifyContent: 'center' }),
  threadsPanel: css.class({ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }),
  settingsActions: css.class({ display: 'flex', alignItems: 'center', gap: 0.5 }),
  settingsTab: css.class({ boxSizing: 'border-box', height: '100%', overflowY: 'auto', padding: 3, phone: { padding: 2 } }),
  main: css.class({
    display: 'flex',
    flexDirection: 'column',
    minWidth: 0,
    minHeight: 0,
    height: '100dvh',
    // The layout (and the boundary Foldkit may wrap it in) fills the main area; the pairing strip takes its own row.
    '& > *': { flex: 1, width: '100%', minWidth: 0, minHeight: 0 },
    '& > [data-webmcp-pairing]': { flex: '0 0 auto' },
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
  // The drawer's threads: rows like its controls, scrolling on their own so the app's controls stay reachable.
  drawerThreads: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 0.25,
    minHeight: 0,
    overflowY: 'auto',
    paddingBlock: 1,
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: 'border',
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
  }),
  drawerThread: css.class({
    display: 'flex',
    boxSizing: 'border-box',
    width: '100%',
    minHeight: '44px',
    alignItems: 'center',
    paddingBlock: 0,
    paddingInline: 1.5,
    borderWidth: 0,
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'md',
    textAlign: 'left',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    '&[data-active="true"]': { backgroundColor: 'bg-active', color: 'fg' },
  }),
  drawerEmpty: css.class({ paddingInline: 1.5, paddingBlock: 1 }),
  landing: css.class({ display: 'flex', flexDirection: 'column', minHeight: 0, marginBottom: 2 }),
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
    _hover: { backgroundColor: 'bg-hover', color: 'fg', '&[aria-expanded="true"]': { backgroundColor: 'bg-active' } },
    '&[aria-expanded="true"]': { backgroundColor: 'bg-active', color: 'fg' },
    phone: { height: '44px', maxWidth: '160px' },
  }),
  chipLabel: css.class({ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }),
  headerButton: css.class({ width: '30px', minWidth: '30px', height: '30px', minHeight: '30px', padding: 0 }),
  // The dialog's content: a vertical section list beside the shown section on a wide screen, one full-screen list or
  // section on a phone. Capped to the dialog's own height, so the section panel scrolls inside instead of growing the
  // dialog past the viewport (a Settings body is thousands of pixels tall). A phone's sheet breaks out of the dialog
  // panel's padding to fill the screen, as the phone design asks.
  // The WebMCP pairing: a strip above the layout, never an overlay, so it cannot cover the controls it protects.
  webmcpPairing: css.class({
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 0.5,
    paddingInline: 1.5,
    paddingBlock: 0.5,
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
    backgroundColor: 'bg-raised',
    color: 'fg-muted',
    fontSize: 'xs',
    phone: { '& :is(button, a, [role="button"])': { minWidth: '44px', minHeight: '44px' } },
  }),
  webmcpPairingId: css.class({ fontFamily: 'mono', overflowWrap: 'anywhere' }),
  settingsSheet: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1.5,
    minWidth: 0,
    maxHeight: 'calc(100dvh - 48px)',
    overflow: 'hidden',
    phone: {
      position: 'fixed',
      inset: 0,
      boxSizing: 'border-box',
      width: '100vw',
      height: '100dvh',
      maxHeight: '100dvh',
      paddingInline: 2,
      $raw: { paddingTop: 'max(16px, env(safe-area-inset-top))', paddingBottom: 'max(16px, env(safe-area-inset-bottom))' },
      gap: 1,
      backgroundColor: 'bg-raised',
      borderRadius: 0,
    },
  }),
  settingsHead: css.class({ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }),
  settingsSubhead: css.class({ margin: 0, fontSize: 'md', fontWeight: 'semibold' }),
}

/** The theme switch: system → light → dark, its icon the scheme it paints now. */
const themeButton = (model: Model, h: HtmlBuilder<Message>, options: { readonly id: string; readonly compact: boolean }): Html => {
  const theme = Surface.read(ThemeSurface, model).theme
  const mode = painted(theme).mode
  const next = PageTheme.nextMode(mode)
  return Button.view(
    {
      label: options.compact ? `Theme: ${modeLabels[mode]}` : `Theme: ${modeLabels[mode]}`,
      icon: icon(mode === 'system' ? 'monitor' : mode === 'light' ? 'sun' : 'moon', h),
      style: options.compact ? IconStyle : SettingsButtonStyle,
      onClick: Shell.Message.GotThemeMessage({ message: ThemeMessage.Chose({ mode: next }) }),
      attributes: {
        button: [
          h.Id(options.id),
          h.DataAttribute('theme-mode', mode),
          // `false` while a choice is on its way to `web.theme` (a reload then would read the previous one back).
          h.DataAttribute('theme-saved', String(!theme.saving)),
          ...(theme.notice === '' ? [] : [h.DataAttribute('theme-notice', theme.notice)]),
          h.Title(theme.notice === '' ? `Theme: ${modeLabels[mode]} (switch to ${modeLabels[next].toLowerCase()})` : theme.notice),
          ...(options.compact ? [h.Class(styles.railButton)] : [h.Class(styles.settingsButton)]),
        ],
      },
    },
    h,
  )
}

/**
 * The app's own controls: the Board (while the backlog plugin is on), Install, the theme switch, Settings and the
 * connection dot. The left rail's foot on a wide screen (`compact`), the phone's menu otherwise.
 */
const appControls = (model: Model, h: HtmlBuilder<Message>, compact: boolean): ReadonlyArray<Html> => {
  const shell = Surface.read(ShellSurface, model)
  const button = compact ? IconStyle : SettingsButtonStyle
  const width = compact ? styles.railButton : styles.settingsButton
  return [
    // The Board only while the backlog plugin is on: turning it on is a Settings › Plugins switch.
    shell.enabledPlugins.includes('backlog')
      ? boardLauncher(h, Shell.Message.GotBacklogMessage({ message: BacklogMessage.Opened() }), { style: button, width })
      : null,
    shell.installable
      ? Button.view(
          {
            label: 'Install',
            icon: icon('install', h),
            style: button,
            onClick: Shell.Message.PressedInstall(),
            attributes: { button: [h.Id('install-app'), h.Class(width), h.Title('Install maocode as an app')] },
          },
          h,
        )
      : null,
    shell.enabledPlugins.includes('inbox')
      ? Button.view(
          {
            label: 'Notifications',
            icon: icon('bell', h),
            style: button,
            onClick: Shell.Message.OpenedNotificationInbox(),
            attributes: { button: [h.Class(width), h.Title('Notifications')] },
          },
          h,
        )
      : null,
    shell.enabledPlugins.includes('webmcp') && !model.webmcpRequested
      ? Button.view(
          {
            label: 'Pair WebMCP',
            icon: icon('tab', h),
            style: button,
            onClick: Shell.Message.WebMcpPairRequested(),
            attributes: { button: [h.Id('pair-webmcp'), h.Class(width), h.DataAttribute('drawer-row', 'pair-webmcp')] },
          },
          h,
        )
      : null,
    themeButton(model, h, { id: 'theme-switch', compact }),
    Button.view(
      {
        label: 'Settings',
        icon: icon('settings', h),
        style: button,
        onClick: Shell.Message.OpenedSettings(),
        attributes: { button: [h.Id('open-settings'), h.Class(width), h.Title('Settings')] },
      },
      h,
    ),
    h.span(
      [h.Id('connection'), h.Class(connectionDot(shell.status)), h.DataAttribute('status', shell.status), h.Title(`Connection ${shell.status}`)],
      [h.span([h.Class(srOnly)], [shell.status])],
    ),
  ]
}

/** The phone's app menu: a drawer from the left, since a phone draws no rail. */
const sidebarView = (model: Model, h: HtmlBuilder<Message>): Html => {
  const shell = Surface.read(ShellSurface, model)
  return h.aside(
    [
      h.Id('sidebar'),
      h.Class(classes(styles.sidebar, phoneTargets)),
      h.AriaLabel('Menu'),
      h.OnKeyDownPreventDefault(key => (key === 'Escape' && shell.sidebarOpen ? Option.some(Shell.Message.ClosedSidebar()) : Option.none())),
    ],
    [
      h.div(
        [h.Class(styles.sidebarHead)],
        [
          h.span([h.Class(styles.brand)], ['maocode']),
          Button.view(
            {
              label: 'Close menu',
              icon: icon('close', h),
              style: IconStyle,
              onClick: Shell.Message.ClosedSidebar(),
              attributes: { button: [h.Class(styles.drawerOnly)] },
            },
            h,
          ),
        ],
      ),
      h.div(
        [h.Class(styles.menuList)],
        [
          // A phone user looks for threads and a new thread in the menu, not behind the top strip's Threads tab.
          Button.view(
            {
              label: 'New thread',
              icon: icon('plus', h),
              style: SettingsButtonStyle,
              onClick: Shell.Message.PaletteRan({ action: { _tag: 'NewThread' } }),
              attributes: { button: [h.Id('drawer-new-thread'), h.Class(styles.settingsButton), h.DataAttribute('drawer-row', 'new-thread')] },
            },
            h,
          ),
          drawerThreads(model, h),
          ...appControls(model, h, false),
        ],
      ),
    ],
  )
}

/**
 * The drawer's thread list: the first eight of the same threads the Threads panel lists (`model.threadTitles`), drawn
 * as rows of its own. A second draw of the panel's own view would repeat its ids (`#thread-list`, `#new-thread`), so
 * these rows carry their own, and picking one goes through the list's own message so the shell closes the drawer and
 * opens the thread.
 */
const drawerThreads = (model: Model, h: HtmlBuilder<Message>): Html => {
  const active = currentThreadId(model)
  const threads = model.threadTitles.slice(0, 8)
  return h.div(
    [h.Id('drawer-threads'), h.Class(styles.drawerThreads), h.AriaLabel('Threads')],
    threads.length === 0
      ? [h.p([h.Class(classes(settingsNote, styles.drawerEmpty))], ['No thread yet.'])]
      : threads.map(thread =>
          h.button(
            [
              h.Id(`drawer-thread-${thread.threadId}`),
              h.Class(styles.drawerThread),
              h.DataAttribute('drawer-row', thread.threadId),
              h.DataAttribute('active', String(thread.threadId === active)),
              h.Title(thread.title),
              h.OnClick(
                Shell.Message.GotThreadListMessage({ message: ThreadListMessage.Selected({ threadId: thread.threadId, title: thread.title, newTab: false }) }),
              ),
            ],
            [h.span([h.Class(truncate)], [thread.title])],
          ),
        ),
  )
}

const openThreadIdsOf = (model: Model): ReadonlyArray<string> =>
  Object.values(model.threads).flatMap(item => (item.threadView.threadId === '' ? [] : [item.threadView.threadId]))

/**
 * A phone's new-thread page draws the thread list above its composer: agent workbenches on a phone (Codex, Cursor,
 * Claude Code, opencode, Copilot) open on the running and recent work beside a way to start new, and a list only
 * behind the menu made an app with threads look empty (plans/09-decisions.md, Phone landing). The phone shows one
 * panel at a time, so this is the list's only draw while the page shows; a wide screen docks it beside the page, and a
 * first run with no thread keeps the page to its setup card.
 */
const landingThreads = (model: Model, h: HtmlBuilder<Message>): Html | null =>
  model.panels.phone && model.threadTitles.length > 0
    ? h.div(
        [h.Class(classes(styles.landing, phoneTargets)), h.DataAttribute('landing-threads', '')],
        [children.threadList.view(model, h, { activeId: '', openIds: openThreadIdsOf(model) })],
      )
    : null

/** The thread list as a panel: the left sidebar's Threads by default, with the plugins' sidebar sections and status items. */
const threadsPanelView = (model: Model, h: HtmlBuilder<Message>): Html => {
  const openThreadIds = openThreadIdsOf(model)
  return h.div(
    [h.Class(classes(styles.threadsPanel, phoneTargets)), h.DataAttribute('threads-panel', '')],
    [
      children.threadList.view(model, h, { activeId: currentThreadId(model), openIds: openThreadIds }),
      filled(shellSlots.sidebar) ? h.div([h.Class(styles.sidebarSlot)], [sidebarSlot(model, h, { slot: { name: shellSlots.sidebar, input: {} } })]) : null,
      // Plugin status items (`statusbar.items`): one quiet row under the list, wrapping when crowded. The slot carries
      // the focused thread (else the first open one), so the portals count follows the panel the person is looking at.
      filled(shellSlots.statusbar)
        ? h.div(
            [h.Class(styles.statusRow), h.DataAttribute('statusbar', '')],
            [statusSlot(model, h, { slot: { name: shellSlots.statusbar, input: { threadId: currentThreadId(model) || openThreadIds[0] || '' } } })],
          )
        : null,
    ],
  )
}

/** The phone's way to the threads drawer (and Settings in it); hidden on a wide screen, where the sidebar is a column. */
const drawerButton = (model: Model, h: HtmlBuilder<Message>, id: string): Html =>
  Button.view(
    {
      label: 'Menu',
      icon: icon('panel', h),
      style: IconStyle,
      onClick: Shell.Message.ToggledSidebar(),
      attributes: { button: [h.Id(id), h.Class(styles.drawerOnly), h.AriaExpanded(model.sidebarOpen), h.AriaControls('sidebar')] },
    },
    h,
  )

/**
 * What the shell draws into one thread panel: the drawer button (phone), the model chip, budgets, plugin slots, the
 * palette button, the first-run checklist and plugin cards. The rest of the panel is its own (`thread-panel.ts`).
 */
const threadInputs = (model: Model, h: HtmlBuilder<Message>, item: ThreadPanelModel, panel: string) => {
  const { threadView } = item
  const threadId = threadView.threadId
  // Slot ids name the panel too: two tabs on one thread draw its header, cards and footers once each.
  const at = (slot: string, key: string) => slotIn(`${slot}:${panel}:${key}`)
  const chipLabel = threadView.agent.model !== '' ? threadView.agent.model : threadView.agent.id !== '' ? threadView.agent.id : 'Choose model'
  return {
    lead: () => drawerButton(model, h, scopedId('open-sidebar')),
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
      threadId === '' ? null : at('thread-header-slot', threadId)(model, h, { slot: { name: threadHeaderSlot, input: { threadId }, key: threadId } }),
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
    // One placement of the checklist: only the current New thread tab draws it (two drew one slot twice and crashed),
    // so another New thread tab says how to start instead of looking broken.
    // A served page never draws it: `mao serve` answers a browser on another machine, and every step it lists (`Trust
    // this project`, `Connect a model`) is that machine's own shell work a viewer cannot complete (QA remote #6).
    onboarding: () => {
      if (!EmptyActions.showsOnboarding({ threadId, served: viewer.served })) return null
      return model.currentPanel === '' || model.threads[model.currentPanel] === item
        ? children.onboarding.view(model, h)
        : h.p([h.Class(settingsNote)], ['Type below to start this thread.'])
    },
    landing: () => (threadId === '' && (model.currentPanel === '' || model.threads[model.currentPanel] === item) ? landingThreads(model, h) : null),
    toolCard: (row: { readonly tool: string; readonly callId: string }) =>
      filled(shellSlots.toolCard(row.tool))
        ? at('timeline-card-slot', row.callId)(model, h, {
            slot: { name: shellSlots.toolCard(row.tool), input: { threadId, callId: row.callId }, key: row.callId },
          })
        : h.span([], []),
    // Plugin details beside a tool row's head and after a finished turn (`timeline.tool.meta`, `timeline.turn.footer`).
    toolMeta: (row: { readonly tool: string; readonly callId: string }) =>
      filled(shellSlots.toolMeta)
        ? at('timeline-tool-meta-slot', row.callId)(model, h, {
            slot: { name: shellSlots.toolMeta, input: { threadId, callId: row.callId }, key: row.callId },
          })
        : null,
    turnFooter: (turn: { readonly runId: string }) =>
      filled(shellSlots.turnFooter)
        ? at('timeline-turn-footer-slot', turn.runId)(model, h, {
            slot: { name: shellSlots.turnFooter, input: { threadId, runId: turn.runId }, key: turn.runId },
          })
        : null,
    shareDraft: model.enabledPlugins.includes('drafts'),
    // The first-run card is the empty page's one prompt: while it is on screen (an unfinished setup nobody dismissed) the
    // starter tasks wait (VISION §2.13). `placed` is the report read at least once: before that the page knows neither
    // prompt yet, and asks for none.
    showStarters: !viewer.served && model.onboarding.placed > 0 && !model.onboarding.visible,
    accessories: () =>
      filled(shellSlots.composer)
        ? at('composer-accessories-slot', threadId)(model, h, { slot: { name: shellSlots.composer, input: { threadId }, key: threadId } })
        : null,
  }
}

/** One Settings section's panel, by its value in the list: a built-in view, a registered island (`island:<id>`) or a
 * plugin's `settings.sections` contribution (`plugin:<id>`). */
const settingsSectionPanel = (model: Model, h: HtmlBuilder<Message>, value: string): Html => {
  if (value === 'general') return children.config.view(model, h)
  // The manager first; the hot-plugin versions (history and revert) below it.
  if (value === 'plugins')
    return h.div(
      [h.Class(settingsPanel)],
      [children.pluginManager.view(model, h), h.h3([h.Class(styles.settingsSubhead)], ['Plugin file versions']), children.plugins.view(model, h)],
    )
  if (value === 'usage') return children.usage.view(model, h, { titles: Object.fromEntries(model.threadTitles.map(thread => [thread.threadId, thread.title])) })
  if (value === 'traces') return children.traces.view(model, h)
  if (value === 'budgets') return children.budgets.view(model, h)
  if (value === 'profile') return children.profiles.view(model, h)
  if (value === 'accounts') return children.accounts.view(model, h)
  if (value === 'harnesses') return children.harnesses.view(model, h)
  const id = value.slice(7)
  // Keyed by the entry: two islands are the same `div` shape, so an unkeyed one is patched in place instead of mounted,
  // and the second section showed the first island (its host element reused, its mount never run).
  if (value.startsWith('island:')) return h.keyed('div')(value, [h.Class(settingsPanel)], [children.islandHost.viewIn(value)(model, h, { id, params: {} })])
  return h.div(
    [h.Class(settingsPanel), h.DataAttribute('settings-section', id)],
    [slotIn(`settings-sections-slot:${id}`)(model, h, { slot: { name: shellSlots.settings, input: {}, key: 'settings', item: id } })],
  )
}

/**
 * Settings' sections, built for the vertical list (`views/settings-sections.ts`): the same in the dialog and in the
 * Settings panel (only one of them is ever drawn). `draw` runs for the shown section only, so opening Settings touches
 * one body, not eleven.
 */
const settingsSections = (model: Model, h: HtmlBuilder<Message>): Html =>
  children.settingsSections.view(model, h, {
    selected: model.settingsTab,
    phone: model.panels.phone,
    draw: value => settingsSectionPanel(model, h, value),
  })

const settingsAction = (h: HtmlBuilder<Message>, options: { readonly id: string; readonly label: string; readonly icon: Html; readonly onClick: Message }) =>
  Button.view(
    {
      label: options.label,
      icon: options.icon,
      style: IconStyle,
      onClick: options.onClick,
      attributes: { button: [h.Id(options.id), h.Title(options.label)] },
    },
    h,
  )

/**
 * Settings opens as a dialog (VS Code's): Expand fills the window, Open as tab moves it into the layout as a Settings
 * panel that splits, moves and docks like any other.
 */
const settingsView = (model: Model, h: HtmlBuilder<Message>): Html => {
  const { settings } = Surface.read(SettingsSurface, model)
  const expanded = Surface.read(ShellSurface, model).settingsExpanded
  return h.submodel({
    slotId: settings.id,
    model: settings,
    view: UiDialog.view,
    viewInputs: {
      toView: Dialog.toView(
        [(expanded ? ExpandedDialogStyle : DialogStyle).mixin, ...Dialog.focusReturn],
        { h, isLeaving: Dialog.isLeaving(settings) },
        dialog =>
          h.dialog(
            dialog.dialog,
            dialog.isVisible
              ? [
                  h.div(dialog.backdrop),
                  h.div(dialog.panel, [
                    h.div(
                      [h.Class(classes(styles.settingsSheet, phoneTargets)), h.DataAttribute('settings-expanded', String(expanded))],
                      [
                        h.div(
                          [h.Class(styles.settingsHead)],
                          [
                            h.h2(dialog.title, ['Settings']),
                            h.div(
                              [h.Class(styles.settingsActions)],
                              [
                                settingsAction(h, {
                                  id: 'settings-expand',
                                  label: expanded ? 'Restore size' : 'Expand',
                                  icon: icon(expanded ? 'collapse' : 'expand', h),
                                  onClick: Shell.Message.ToggledSettingsSize(),
                                }),
                                settingsAction(h, {
                                  id: 'settings-as-tab',
                                  label: 'Open as tab',
                                  icon: icon('tab', h),
                                  onClick: Shell.Message.OpenedSettingsTab(),
                                }),
                                h.button([...dialog.closeButton, h.AriaLabel('Close settings')], [icon('close', h)]),
                              ],
                            ),
                          ],
                        ),
                        settingsSections(model, h),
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

/**
 * A thread tab's live title. The list comes first: a rename (`threads.rename`) changes it at once, while the live panel
 * only learns the title when its own thread is reloaded (QA #14 kept the old title). Else the panel's, then the tab's.
 */
const panelTitle = (model: Model, panel: Panel): string | undefined => {
  if (panel.kind !== shellKinds.thread) return undefined
  const threadId = threadOf(panel)
  if (threadId === '') return 'New thread'
  const listed = model.threadTitles.find(thread => thread.threadId === threadId)?.title
  if (listed !== undefined) return listed
  const shown = model.threads[panel.id]?.threadView
  if (shown !== undefined && shown.threadId === threadId && shown.title !== '') return shown.title
  return panel.title
}

/** Draws the shell's panel kinds; a plugin's kind with a hosted body never reaches here. */
const panelView = (model: Model, h: HtmlBuilder<Message>, panel: Panel): Html => {
  if (panel.kind === shellKinds.thread) {
    const item = model.threads[panel.id]
    // The moment between a tab opening and its live panel joining (one update): an empty panel, not a flash of another.
    if (item === undefined) return h.div([h.Class(panelPadding), h.AriaBusy(true)], [])
    const plain = model.currentPanel === '' ? panel.id : model.currentPanel
    return withIdScope(panel.id === plain ? '' : panel.id, () => children.threads.view(model, h, panel.id, threadInputs(model, h, item, panel.id)))
  }
  const titles = Object.fromEntries(model.threadTitles.map(thread => [thread.threadId, thread.title]))
  if (panel.kind === shellKinds.usage) return h.div([h.Class(panelPadding)], [usagePanel(model, h, { titles })])
  if (panel.kind === shellKinds.traces) return h.div([h.Class(panelPadding)], [tracesPanel(model, h)])
  if (panel.kind === shellKinds.threads) return threadsPanelView(model, h)
  // The dialog is closed while Settings is a tab (`OpenedSettingsTab`), so its sections are drawn once.
  if (panel.kind === shellKinds.settings)
    return h.div([h.Class(classes(styles.settingsTab, phoneTargets)), h.DataAttribute('settings-panel', '')], [settingsSections(model, h)])
  // A registered island's panel (`effect-ui/islands.ts`): the host draws it, lazily, with this panel's params.
  const island = islands.find(entry => entry.id === panel.kind)
  if (island !== undefined) return h.div([h.Class(panelPadding)], [children.islandHost.view(model, h, { id: island.id, params: panel.params })])
  return h.p([h.Class(panelPadding)], [`No view for the ${panel.kind} panel: enable the plugin that provides it, or close this tab.`])
}

// Usage and Traces are drawn twice, in their panel and in a Settings tab: each placement is its own slot (two draws of
// one placement crashed the page with a duplicate `h.submodel` slotId, test/usage-settings.system.test.ts).
const usagePanel = children.usage.viewIn('usage-panel')
const tracesPanel = children.traces.viewIn('traces-panel')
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
  toolMeta: 'timeline.tool.meta',
  turnFooter: 'timeline.turn.footer',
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
    composerOpen: item !== undefined,
    canSend: item !== undefined && (item.threadView.draft.trim() !== '' || (!item.threadView.busy && item.threadView.pending.length > 0)),
    canAttach: item !== undefined && !item.threadView.busy && item.threadView.pending.length < maxPending,
    pluginPanels: registry
      .kinds()
      .filter(kind => kind.plugin !== undefined)
      .map(kind => kind.id),
  }
  return {
    title: empty ? 'maocode' : `${item.threadView.title} · maocode`,
    body: h.div(
      [h.Class(styles.app), h.DataAttribute('sidebar', model.sidebarOpen ? 'open' : 'closed')],
      [
        // A phone draws no rail: its app menu is a drawer the switcher's lead button opens.
        model.panels.phone ? sidebarView(model, h) : null,
        model.panels.phone ? h.div([h.Class(styles.scrim), h.AriaHidden(true), h.OnClick(Shell.Message.ClosedSidebar())], []) : null,
        h.main(
          [h.Id('thread-view'), h.Class(styles.main), h.DataAttribute('empty', empty ? 'true' : 'false')],
          [
            model.webmcpRequested || model.webmcpError !== ''
              ? h.div(
                  [h.Class(styles.webmcpPairing), h.AriaLive('polite'), h.DataAttribute('webmcp-pairing', '')],
                  [
                    model.webmcpPairing === null
                      ? h.span([], [model.webmcpError || 'Pairing this tab…'])
                      : h.span([], [`WebMCP paired for ${model.webmcpPairing.participant} · ${model.webmcpPairing.origin} · expires after 5 minutes · `]),
                    model.webmcpPairing === null ? null : h.code([h.Id('webmcp-pairing-id'), h.Class(styles.webmcpPairingId)], [model.webmcpPairing.id]),
                    Button.view(
                      {
                        label: model.webmcpRequested ? 'Revoke WebMCP' : 'Dismiss',
                        style: ButtonStyles.secondary,
                        onClick: Shell.Message.WebMcpPairEnded({ error: '' }),
                      },
                      h,
                    ),
                  ],
                )
              : null,
            children.panels.view(model, h, {
              panelView: panel => panelView(model, h, panel),
              panelTitle: panel => panelTitle(model, panel),
              // The left rail's foot: the app's own controls (Settings, theme, Install, Board, connection).
              // Everything moved into the sidebars or closed: the main area offers a new thread instead of a blank.
              emptyMain: () =>
                Button.view(
                  {
                    label: 'New thread',
                    icon: icon('plus', h),
                    style: ButtonStyles.secondary,
                    onClick: Shell.Message.PaletteRan({ action: { _tag: 'NewThread' } }),
                    attributes: { button: [h.Id('main-new-thread')] },
                  },
                  h,
                ),
              railFoot: side => (side === 'left' ? h.div([h.Class(styles.menuList), h.DataAttribute('rail-foot', '')], appControls(model, h, true)) : null),
              // A thread panel draws its own drawer button; every other panel gets it before the phone's switcher.
              phoneLead: panel => (panel?.kind === shellKinds.thread ? null : h.span([h.Class(phoneTargets)], [drawerButton(model, h, 'open-sidebar')])),
            }),
          ],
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
        h.div(
          [h.Key(`palette:open:${String(model.palette.open)}`), ...(model.palette.open ? [h.OnMount(PaletteFocus())] : [])],
          [
            paletteView(
              {
                model: model.palette,
                context: paletteContext,
                actions: loadedShellActions() ?? [],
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
        children.shortcuts.view(model, h),
      ],
    ),
  }
}

/**
 * The command list's field takes the focus when the list opens, from whichever control asked for it: the Commands chip,
 * ⌘K, or `/` in the composer. The wrapper around the list carries a Key that changes with the open flag, so the mount
 * runs again on every open (an attribute focus would depend on the browser honouring autofocus).
 */
const PaletteFocus = Mount.defineStream('PaletteFocus', {
  messages: [Shell.Message.MovedFocus],
  execute: ({ element }) => Stream.fromEffect(Effect.sync(() => element.querySelector('input')?.focus())).pipe(Stream.drain),
})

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
/**
 * The page's first state: the shell's seed, then Settings on the section the URL names (the thread and panel a link
 * carries are applied by the layout store's load). With routing, Foldkit hands this function the boot URL.
 */
const startedAt = (url: Url) => {
  const state = PageUrl.decode(Option.getOrElse(url.search, () => ''))
  const started = placements.initial({
    status: 'connecting',
    webmcpRequested: false,
    webmcpPairing: null,
    webmcpError: '',
    sidebarOpen: false,
    settingsTab: state.settings === '' ? 'general' : state.settings,
    agentChoices: {},
    palette: paletteInitial,
    paletteRequest: null,
    pageRun: null,
    picker: pickerInitial,
    threadPanelRequest: null,
    draftPanelRequest: null,
    closedThread: null,
    threadSync: {},
    currentPanel: '',
    runFollow: {},
    installable: false,
    enabledPlugins: [],
    settingsExpanded: false,
    threadTitles: [],
  })
  if (state.settings === '') return started
  const opened = openSettings(started.model)
  return { model: opened.model, commands: [...(started.commands ?? []), ...opened.commands] }
}

export const threadsApplication = placements.runtime({
  Model: Shell.Model,
  initial: startedAt,
  routing: {
    onUrlRequest: (request: typeof UrlRequest.Type) =>
      Shell.Message.RequestedUrl({
        external: request._tag === 'External',
        search: request._tag === 'External' ? '' : Option.getOrElse(request.url.search, () => ''),
      }),
    onUrlChange: (url: Url) => Shell.Message.ChangedUrl({ search: Option.getOrElse(url.search, () => '') }),
  },
  update: placements.update((model, message) =>
    Match.valueTags(message, {
      ReceivedStatus: ({ status }) => ({ model: { ...model, status, ...(status === 'connected' ? {} : { webmcpRequested: false, webmcpPairing: null }) } }),
      ReceivedThreadTitles: ({ threads }) => ({ model: { ...model, threadTitles: threads } }),
      // The browser landed on another URL: Back, Forward, a reload, a link. The page follows the address bar.
      ChangedUrl: ({ search }) => appliedUrl(model, PageUrl.decode(search)),
      // A link the page holds: an internal one is a URL the page follows; an external one is the browser's own (the
      // page leaves it alone, as it did before routing existed).
      RequestedUrl: ({ external, search }) => (external ? { model } : appliedUrl(model, PageUrl.decode(search))),
      WebMcpPairRequested: () => ({ model: { ...model, webmcpRequested: true, webmcpError: '' } }),
      WebMcpPaired: pairing => ({
        model: model.webmcpRequested ? { ...model, webmcpPairing: { id: pairing.id, origin: pairing.origin, participant: pairing.participant } } : model,
      }),
      WebMcpPairEnded: ({ error }) => ({ model: { ...model, webmcpRequested: false, webmcpPairing: null, webmcpError: error } }),
      ToggledSidebar: () => ({
        model: { ...model, sidebarOpen: !model.sidebarOpen },
        commands: [MoveFocus({ selector: model.sidebarOpen ? '#open-sidebar' : '#sidebar button, #new-thread' })],
      }),
      ClosedSidebar: () => (model.sidebarOpen ? { model: { ...model, sidebarOpen: false }, commands: [MoveFocus({ selector: '#open-sidebar' })] } : { model }),
      MovedFocus: () => ({ model }),
      LoadedPluginUi: ({ enabled }) => ({ model: { ...model, enabledPlugins: enabled } }),
      // The board mounts and unmounts through its own request: the launcher opens it, and its island closes it.
      RequestedThreadPanel: ({ request }) => ({
        model: { ...model, threadPanelRequest: null },
        commands: [OpenThreadPanel({ threadId: request.threadId, title: request.title, replace: !request.newTab, panel: request.panel })],
      }),
      ClosedThreadTab: ({ thread }) => {
        const panel = Object.values(model.panels.layout.panels).find(candidate => candidate.kind === shellKinds.thread && threadOf(candidate) === thread)
        return panel === undefined
          ? { model: { ...model, closedThread: null } }
          : { model: { ...model, closedThread: null }, commands: [CloseThreadTab({ panel: panel.id })] }
      },
      SyncedThreadPanels: () => syncThreads(model),
      RequestedDraftPanel: ({ request }) => ({ model: { ...model, draftPanelRequest: null }, commands: [OpenDraftPanel(request)] }),
      ChangedInstall: ({ event }) => ({ model: { ...model, installable: event === 'available' } }),
      PressedInstall: () => ({ model: { ...model, installable: false }, commands: [PromptInstall()] }),
      AnsweredInstall: ({ outcome }) => ({ model: { ...model, installable: outcome === 'unavailable' ? false : model.installable } }),
      OpenedNotificationInbox: () => ({
        model: { ...model, sidebarOpen: false },
        commands: [OpenedIslandPanel({ kind: 'notification-inbox', params: {} })],
      }),
      OpenedSettings: () => openSettings({ ...model, sidebarOpen: false }),
      OpenedSettingsTab: () => {
        const closed = children.settings.helpers.close()(model)
        return { model: closed.model, commands: [...(closed.commands ?? []), OpenSettingsPanel(), LoadSettings(), LoadPluginManager()] }
      },
      ToggledSettingsSize: () => ({ model: { ...model, settingsExpanded: !model.settingsExpanded } }),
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
      // A failure while a form is open is that form's own: it stays beside the fields the person filled in.
      PaletteFailed: ({ message }) => ({
        model: {
          ...model,
          palette: {
            ...model.palette,
            answering: false,
            loading: false,
            ...(model.palette.form === null ? { error: message } : { form: { ...model.palette.form, error: message } }),
          },
          paletteRequest: null,
        },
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
        const toolsBody = loadedPaletteTools()
        if (form === null || tool === undefined || toolsBody === undefined) return { model }
        const built = toolsBody.inputOf(tool, form)
        if ('error' in built) return { model: { ...model, palette: { ...model.palette, form: { ...form, error: built.error } } } }
        const action = { _tag: 'RunTool' as const, operation: tool.operation, input: built.input }
        // The previous refusal is about the values just changed: the run clears it before asking again.
        return { model: { ...model, paletteRequest: action, palette: { ...model.palette, answering: true, error: '', form: { ...form, error: '' } } } }
      },
      PaletteToolBack: () => ({
        model: { ...model, palette: { ...model.palette, form: null, result: null, error: '' } },
        commands: [MoveFocus({ selector: '#palette-input' })],
      }),
      // The form stays open with its result: the same action can run again with other values.
      PaletteToolAnswered: ({ result }) => ({ model: { ...model, paletteRequest: null, palette: { ...model.palette, answering: false, result, error: '' } } }),
      // A palette open before the chunk arrived lists the actions now.
      LoadedShellActions: () => ({ model: { ...model, palette: { ...model.palette } } }),
      // A refused action reopens the palette with the reason.
      FinishedPageRun: ({ error }) => ({
        model: { ...model, pageRun: null, ...(error === '' ? {} : { palette: { ...paletteInitial, open: true, error } }) },
      }),
      PaletteRan: ({ action }) => {
        switch (action._tag) {
          case 'OpenTool':
            return {
              model: { ...model, palette: { ...model.palette, form: toolFormFor(action.operation), result: null, error: '' } },
              commands: [MoveFocus({ selector: '#tool-form input, #tool-form select, #tool-form textarea, #tool-run' })],
            }
          case 'RunTool':
            return { model: { ...model, paletteRequest: action, palette: { ...model.palette, answering: true, error: '' } } }
          case 'Page':
            return {
              model: { ...model, palette: paletteInitial, pageRun: { name: action.name, input: action.input } },
              commands: [MoveFocus({ selector: inCurrent(model, '#message-draft') })],
            }
          case 'Approve':
          case 'Reject':
          case 'Interrupt':
          case 'ResumeBudget':
            return {
              model: { ...model, paletteRequest: action, palette: { ...model.palette, answering: true, error: '' } },
            }
          case 'NewThread':
            // The drawer's own row opens it: the page it opens is behind the drawer, so the drawer closes here too.
            return {
              model: { ...openThreadFrom(model, '', ''), sidebarOpen: false },
              commands: [MoveFocus({ selector: inCurrent(model, '#message-draft') })],
            }
          case 'SwitchThread':
            return { model: openThreadFrom(model, action.threadId, action.title), commands: [MoveFocus({ selector: inCurrent(model, '#message-draft') })] }
          case 'OpenProfiles': {
            const opened = openSettings({ ...model, sidebarOpen: false, palette: paletteInitial, settingsTab: 'profile' })
            return { model: opened.model, commands: [...opened.commands, LoadProfiles()] }
          }
          case 'ChangeModel':
            return {
              model: { ...model, palette: paletteInitial, picker: { ...pickerInitial, open: true, loading: true } },
              commands: [MoveFocus({ selector: '#picker-search' })],
            }
        }
      },
    }),
  ),
  subscriptions: Subscription.aggregate(ownSubscriptions, loadSettingsSectionsAtBoot<Model, Message, KernelClient>()),
  view,
})

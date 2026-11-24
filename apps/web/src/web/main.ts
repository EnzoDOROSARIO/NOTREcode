import { AgentInfo, agentInterrupt, agentsList } from '@maocode/agent-loop/contracts'
import { ModelInfo, modelsList } from '@maocode/models/contracts'
import { runsApprove, runsReject } from '@maocode/runs'
import { ThreadSearchHit, threadsSearch } from '@maocode/threads/contracts'
import * as UiDialog from '@foldkit/ui/dialog'
import { Duration, Effect, Match, Option, Schema, Stream } from 'effect'
import { Command, Subscription } from 'foldkit'
import * as Dom from 'foldkit/dom'
import type { Document, Html, HtmlBuilder } from 'foldkit/html'
import { Bundle } from 'foldkit-bundle'
import { Bundles, Button, Dialog, Recipes, Tabs } from 'foldkit-mixins-ui'
import { Module, Surface } from 'foldkit-surface'
import { describeError } from './errors.ts'
import { icon } from './icons.ts'
import { KernelClient } from './kernel-client.ts'
import { PaletteAction, paletteInitial, PaletteState, paletteView } from './views/palette.ts'
import { Picker, pickerInitial, PickerState, pickerView } from './views/picker.ts'
import { Plugins } from './views/plugins.ts'
import { RunControl, runControlInitial } from './views/run-control.ts'
import { ThreadList } from './views/thread-list.ts'
import { openThread, pendingCall, ThreadView } from './views/thread-view.ts'
import { Usage } from './views/usage.ts'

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
}).pipe(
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
    MovedFocus: {},
  }),
  // Placement order is what an `onOut` may write: run control before the thread view, the thread view before the list.
  Bundle.withChild('runControl', RunControl),
  Bundle.withChild('threadView', ThreadView, {
    onOut: out => model => {
      if (out._tag === 'StartedRun') return { model: { ...model, runControl: runControlInitial(out.runId) } }
      const choice = model.agentChoices[newThreadChoiceKey]
      if (choice === undefined) return { model }
      const { [newThreadChoiceKey]: _draft, ...rest } = model.agentChoices
      return { model: { ...model, agentChoices: { ...rest, [out.threadId]: choice } } }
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
          sidebarOpen: false,
          agentChoices: choices,
          threadView: openThread(model.threadView, threadId, title, threadId === '' ? undefined : choices[threadId]),
          runControl: runControlInitial(''),
        },
      }
    },
  }),
  Bundle.withChild('plugins', Plugins),
  Bundle.withChild('usage', Usage),
  Bundle.withChild('settings', Bundles.Dialog, { args: { id: 'settings' }, onOut: Bundle.ignore }),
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
    Shell.Message.MovedFocus,
  ],
})
const RunControlSurface = App.surface('RunControl', {
  model: ({ model }) => ({ runControl: model.runControl }),
  messages: [Shell.Message.GotRunControlMessage],
})
const ThreadViewSurface = App.surface('ThreadView', {
  model: ({ model }) => ({ threadView: model.threadView }),
  messages: [Shell.Message.GotThreadViewMessage],
})
const ThreadListSurface = App.surface('ThreadList', {
  model: ({ model }) => ({ threadList: model.threadList }),
  messages: [Shell.Message.GotThreadListMessage],
})
const PluginsSurface = App.surface('Plugins', {
  model: ({ model }) => ({ plugins: model.plugins }),
  messages: [Shell.Message.GotPluginsMessage],
})
const UsageSurface = App.surface('Usage', {
  model: ({ model }) => ({ usage: model.usage }),
  messages: [Shell.Message.GotUsageMessage],
})
const SettingsSurface = App.surface('Settings', {
  model: ({ model }) => ({ settings: model.settings, settingsTabs: model.settingsTabs }),
  messages: [Shell.Message.GotSettingsMessage, Shell.Message.GotSettingsTabsMessage],
})

/** Every contribution's Surface, in one module: `Module.validate` refuses a Surface that names an unknown path or Message. */
export const uiModule = Module.make(App, [ShellSurface, RunControlSurface, ThreadViewSurface, ThreadListSurface, PluginsSurface, UsageSurface, SettingsSurface])

const { placements, children } = Shell

/** The drawer, the overlays and the composer put focus where the eye is. */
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
                  default:
                    return Shell.Message.PaletteFailed({ message: 'the palette asked for an action this page does not run' })
                }
              }).pipe(Effect.catch(error => Effect.succeed(Shell.Message.PaletteFailed({ message: describeError(error) })))),
            ),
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

const IconStyle = Recipes.Button.style({ variant: 'icon', tone: 'neutral' })
const SettingsButtonStyle = Recipes.Button.style({ variant: 'ghost', tone: 'neutral' })
const DialogStyle = Recipes.Dialog.style({ size: 'lg' })
const TabsStyle = Recipes.Tabs.style({})

const sidebarView = (model: Model, h: HtmlBuilder<Message>): Html => {
  const shell = Surface.read(ShellSurface, model)
  return h.aside(
    [
      h.Id('sidebar'),
      h.Class('sidebar'),
      h.AriaLabel('Threads'),
      h.OnKeyDownPreventDefault(key => (key === 'Escape' && shell.sidebarOpen ? Option.some(Shell.Message.ClosedSidebar()) : Option.none())),
    ],
    [
      h.div(
        [h.Class('sidebar-head')],
        [
          h.span([h.Class('brand')], ['maocode']),
          Button.view(
            {
              label: 'Close threads',
              icon: icon('close', h),
              style: IconStyle,
              onClick: Shell.Message.ClosedSidebar(),
              attributes: { button: [h.Class('drawer-only')] },
            },
            h,
          ),
        ],
      ),
      children.threadList.view(model, h, { activeId: model.threadView.threadId }),
      h.div(
        [h.Class('sidebar-foot')],
        [
          Button.view(
            {
              label: 'Settings',
              icon: icon('settings', h),
              style: SettingsButtonStyle,
              onClick: Shell.Message.OpenedSettings(),
              attributes: { button: [h.Id('open-settings'), h.Class('settings-button')] },
            },
            h,
          ),
          h.span(
            [h.Id('connection'), h.Class('connection'), h.DataAttribute('status', shell.status), h.Title(`Connection ${shell.status}`)],
            [h.span([h.Class('sr-only')], [shell.status])],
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
    [h.Class('thread-header')],
    [
      Button.view(
        {
          label: 'Threads',
          icon: icon('panel', h),
          style: IconStyle,
          onClick: Shell.Message.ToggledSidebar(),
          attributes: { button: [h.Id('open-sidebar'), h.Class('drawer-only'), h.AriaExpanded(model.sidebarOpen), h.AriaControls('sidebar')] },
        },
        h,
      ),
      h.h1([h.Id('thread-title'), h.Class('thread-title')], [threadView.threadId === '' ? '' : threadView.title]),
      h.div(
        [h.Class('thread-meta')],
        [
          h.button(
            [
              h.Id('model-chip'),
              h.Class('chip'),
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
          Button.view(
            {
              label: 'Commands',
              icon: icon('search', h),
              style: IconStyle,
              onClick: Shell.Message.OpenedPalette(),
              attributes: { button: [h.Id('open-palette'), h.Class('header-button')] },
            },
            h,
          ),
          h.span(
            [h.Id('run-state'), h.Class('run-state'), h.DataAttribute('state', runControl.state), h.AriaLive('polite')],
            words === undefined ? [h.span([h.Class('sr-only')], [runControl.state])] : [h.span([h.Class('run-dot')], []), words],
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
                    [h.Class('settings-sheet')],
                    [
                      h.div(
                        [h.Class('settings-head')],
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
                            { value: 'plugins', label: 'Plugins', panel: children.plugins.view(model, h) },
                            { value: 'usage', label: 'Usage', panel: children.usage.view(model, h, { titles }) },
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

const threadPart = children.threadView.viewIn('thread-timeline')
const composerPart = children.threadView.viewIn('thread-composer')

const view = (model: Model, h: HtmlBuilder<Message>): Document => {
  const empty = model.threadView.threadId === ''
  const pending = model.runControl.pendingApproval
  const paletteContext = {
    threadId: model.threadView.threadId,
    runId: model.runControl.runId,
    busy: model.threadView.busy,
    pendingApproval: pending === null || model.runControl.runId === '' ? null : { runId: model.runControl.runId, approval: pending.key },
  }
  return {
    title: empty ? 'maocode' : `${model.threadView.title} · maocode`,
    body: h.div(
      [h.Class('app'), h.DataAttribute('sidebar', model.sidebarOpen ? 'open' : 'closed')],
      [
        sidebarView(model, h),
        h.div([h.Class('scrim'), h.AriaHidden(true), h.OnClick(Shell.Message.ClosedSidebar())], []),
        h.main(
          [h.Id('thread-view'), h.Class('main'), h.DataAttribute('empty', empty ? 'true' : 'false')],
          [
            headerView(model, h),
            h.div(
              [h.Class('scroll')],
              [
                h.div(
                  [h.Class('column')],
                  [threadPart(model, h, { part: 'timeline' }), children.runControl.view(model, h, { call: pendingCall(model.threadView) })],
                ),
              ],
            ),
            h.div([h.Class('column composer-column')], [composerPart(model, h, { part: 'composer' })]),
          ],
        ),
        settingsView(model, h),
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
    palette: paletteInitial,
    paletteRequest: null,
    picker: pickerInitial,
    threadView: openThread(model.threadView, threadId, title, threadId === '' ? undefined : choices[threadId]),
    runControl: runControlInitial(''),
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
    settingsTab: 'plugins',
    agentChoices: {},
    palette: paletteInitial,
    paletteRequest: null,
    picker: pickerInitial,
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
      PaletteRan: ({ action }) => {
        switch (action._tag) {
          case 'Approve':
          case 'Reject':
          case 'Interrupt':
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

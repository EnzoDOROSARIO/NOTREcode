import * as UiDialog from '@foldkit/ui/dialog'
import { Effect, Match, Option, Schema, Stream } from 'effect'
import { Command, Subscription } from 'foldkit'
import * as Dom from 'foldkit/dom'
import type { Document, Html, HtmlBuilder } from 'foldkit/html'
import { Bundle } from 'foldkit-bundle'
import { Bundles, Button, Dialog, Recipes, Tabs } from 'foldkit-mixins-ui'
import { Module, Surface } from 'foldkit-surface'
import { icon } from './icons.ts'
import { KernelClient } from './kernel-client.ts'
import { Plugins } from './views/plugins.ts'
import { RunControl, runControlInitial } from './views/run-control.ts'
import { ThreadList } from './views/thread-list.ts'
import { openThread, pendingCall, ThreadView } from './views/thread-view.ts'
import { Usage } from './views/usage.ts'

/** The shell: the connection the page holds, the layout's own state, and the UI contributions it places. */
const Shell = Bundle.compose({
  status: Schema.String,
  /** The thread drawer on a phone; the sidebar is always shown on a wide screen. */
  sidebarOpen: Schema.Boolean,
  settingsTab: Schema.String,
}).pipe(
  Bundle.withMessages({
    ReceivedStatus: { status: Schema.String },
    ToggledSidebar: {},
    ClosedSidebar: {},
    OpenedSettings: {},
    MovedFocus: {},
  }),
  // Placement order is what an `onOut` may write: run control before the thread view, the thread view before the list.
  Bundle.withChild('runControl', RunControl),
  Bundle.withChild('threadView', ThreadView, {
    onOut: out => model => ({ model: { ...model, runControl: runControlInitial(out.runId) } }),
  }),
  Bundle.withChild('threadList', ThreadList, {
    onOut: out => model => ({
      model: {
        ...model,
        sidebarOpen: false,
        threadView: out._tag === 'SelectedThread' ? openThread(model.threadView, out.threadId, out.title) : openThread(model.threadView, '', ''),
        runControl: runControlInitial(''),
      },
    }),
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
  model: ({ model }) => ({ status: model.status, sidebarOpen: model.sidebarOpen, settingsTab: model.settingsTab }),
  messages: [Shell.Message.ReceivedStatus, Shell.Message.ToggledSidebar, Shell.Message.ClosedSidebar, Shell.Message.OpenedSettings, Shell.Message.MovedFocus],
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

/** The drawer takes focus when it opens and gives it back to its opener when it closes, so keys stay where the eye is. */
const MoveFocus = Command.define('MoveFocus', {
  args: { selector: Schema.String },
  messages: [Shell.Message.MovedFocus],
  execute: ({ selector }: { readonly selector: string }) =>
    Dom.focus(selector).pipe(
      Effect.as(Shell.Message.MovedFocus()),
      Effect.orElseSucceed(() => Shell.Message.MovedFocus()),
    ),
})

const ownSubscriptions = Subscription.make<Model, Message, KernelClient>()(() => ({
  status: Subscription.persistentEntry(
    Stream.unwrap(KernelClient.use(client => Effect.succeed(client.status))).pipe(
      Stream.map(status => Shell.Message.ReceivedStatus({ status })),
      Stream.catch(() => Stream.make(Shell.Message.ReceivedStatus({ status: 'closed' }))),
    ),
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
          ...(threadView.agent.model === ''
            ? []
            : [h.span([h.Id('agent-chip'), h.Class('chip'), h.Title(`Agent ${threadView.agent.id}`)], [threadView.agent.model])]),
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
      ],
    ),
  }
}

/** The Foldkit runtime config the shell's assembly builds: children placed, their Messages routed through one update. */
export const threadsApplication = placements.runtime({
  Model: Shell.Model,
  initial: { status: 'connecting', sidebarOpen: false, settingsTab: 'plugins' },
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
    }),
  ),
  subscriptions: ownSubscriptions,
  view,
})

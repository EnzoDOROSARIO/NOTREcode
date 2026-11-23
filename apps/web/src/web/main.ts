import { Effect, Match, Schema, Stream } from 'effect'
import { Subscription } from 'foldkit'
import type { Document, HtmlBuilder } from 'foldkit/html'
import { Bundle } from 'foldkit-bundle'
import { Module, Surface } from 'foldkit-surface'
import { KernelClient } from './kernel-client.ts'
import { Plugins } from './views/plugins.ts'
import { RunControl, runControlInitial } from './views/run-control.ts'
import { ThreadList } from './views/thread-list.ts'
import { ThreadView, threadViewInitial } from './views/thread-view.ts'
import { Usage } from './views/usage.ts'

/** The shell: the connection the page holds, and the five UI contributions it places. */
const Shell = Bundle.compose({
  connection: Schema.String,
  status: Schema.String,
  generation: Schema.Number,
  changes: Schema.String,
}).pipe(
  Bundle.withMessages({
    ReceivedStatus: { status: Schema.String },
    ReceivedGeneration: { generation: Schema.Number, changes: Schema.String },
  }),
  // Placement order is what an `onOut` may write: run control before the thread view, the thread view before the list.
  Bundle.withChild('runControl', RunControl),
  Bundle.withChild('threadView', ThreadView, {
    onOut: out => model => ({ model: { ...model, runControl: runControlInitial(out.runId) } }),
  }),
  Bundle.withChild('threadList', ThreadList, {
    onOut: out => model => ({ model: { ...model, threadView: threadViewInitial(out.threadId, out.title) } }),
  }),
  Bundle.withChild('plugins', Plugins),
  Bundle.withChild('usage', Usage),
)
type Model = typeof Shell.Model.Type
type Message = typeof Shell.Message.Type

export const App = Surface.application({ Model: Shell.Model, Message: Shell.Message })

const ShellSurface = App.surface('Shell', {
  model: ({ model }) => ({ connection: model.connection, status: model.status, generation: model.generation, changes: model.changes }),
  messages: [Shell.Message.ReceivedStatus, Shell.Message.ReceivedGeneration],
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

/** Every contribution's Surface, in one module: `Module.validate` refuses a Surface that names an unknown path or Message. */
export const uiModule = Module.make(App, [ShellSurface, RunControlSurface, ThreadViewSurface, ThreadListSurface, PluginsSurface, UsageSurface])

const { placements, children } = Shell

const ownSubscriptions = Subscription.make<Model, Message, KernelClient>()(() => ({
  status: Subscription.persistentEntry(
    Stream.unwrap(KernelClient.use(client => Effect.succeed(client.status))).pipe(
      Stream.map(status => Shell.Message.ReceivedStatus({ status })),
      Stream.catch(() => Stream.make(Shell.Message.ReceivedStatus({ status: 'closed' }))),
    ),
  ),
  generation: Subscription.persistentEntry(
    Stream.unwrap(KernelClient.use(client => Effect.succeed(client.generations))).pipe(
      Stream.map(info =>
        Shell.Message.ReceivedGeneration({
          generation: info.id,
          changes: [...info.changes.added, ...info.changes.removed, ...info.changes.changed].join(', '),
        }),
      ),
      Stream.catch(() => Stream.empty),
    ),
  ),
}))

const view = (model: Model, h: HtmlBuilder<Message>): Document => {
  const status = Surface.read(ShellSurface, model)
  return {
    title: `maocode (${model.threadList.threads.length})`,
    body: h.main(
      [h.Class('app')],
      [
        h.header(
          [h.Class('app-header')],
          [
            h.h1([], ['maocode']),
            h.p([h.Id('connection')], [`connection ${status.status} · generation ${status.generation}`]),
            status.changes === '' ? h.p([h.Id('generation-changes')], []) : h.p([h.Id('generation-changes')], [`plugins: ${status.changes}`]),
          ],
        ),
        children.threadList.view(model, h),
        children.threadView.view(model, h),
        children.runControl.view(model, h),
        children.plugins.view(model, h),
        children.usage.view(model, h),
      ],
    ),
  }
}

/** The Foldkit runtime config the shell's assembly builds: children placed, their Messages routed through one update. */
export const threadsApplication = placements.runtime({
  Model: Shell.Model,
  initial: { connection: '', status: 'connecting', generation: 0, changes: '' },
  update: placements.update((model, message) =>
    Match.valueTags(message, {
      ReceivedStatus: ({ status }) => ({ model: { ...model, status } }),
      ReceivedGeneration: ({ generation, changes }) => ({ model: { ...model, generation, changes } }),
    }),
  ),
  subscriptions: ownSubscriptions,
  view,
})

import { Effect, Match, Schema, Stream } from 'effect'
import { Subscription } from 'foldkit'
import type { Document, HtmlBuilder } from 'foldkit/html'
import { Bundle } from 'foldkit-bundle'
import { Module, Surface } from 'foldkit-surface'
import { headingView } from './heading.ts'
import { KernelClient } from './kernel-client.ts'
import { ThreadList } from './thread-list.ts'

/** The shell: its own connection status, and the thread-list contribution placed under `threadList`. */
const Shell = Bundle.compose({ connectionId: Schema.String, generation: Schema.Number }).pipe(
  Bundle.withMessages({ ReceivedConnection: { connectionId: Schema.String, generation: Schema.Number } }),
  Bundle.withChild('threadList', ThreadList),
)
type Model = typeof Shell.Model.Type
type Message = typeof Shell.Message.Type

export const App = Surface.application({ Model: Shell.Model, Message: Shell.Message })

/** What the thread-list contribution may read and send; the shell refuses to start when a declared path or Message is unknown. */
const ThreadListSurface = App.surface('ThreadList', {
  // Bundle.compose types a child's Model as a Codec, not a Struct, so the reference tree stops at the placement field.
  model: ({ model }) => ({ threadList: model.threadList }),
  messages: [Shell.Message.GotThreadListMessage],
})
const StatusSurface = App.surface('Status', {
  model: ({ model }) => ({ connectionId: model.connectionId, generation: model.generation }),
})

export const uiModule = Module.make(App, [ThreadListSurface, StatusSurface])

const { placements, children } = Shell

const ownSubscriptions = Subscription.make<Model, Message, KernelClient>()(() => ({
  connection: Subscription.persistentEntry(
    Stream.unwrap(KernelClient.use(client => Effect.succeed(client.connection))).pipe(Stream.map(connection => Shell.Message.ReceivedConnection(connection))),
  ),
}))

const view = (model: Model, h: HtmlBuilder<Message>): Document => {
  const status = Surface.read(StatusSurface, model)
  return {
    title: `Threads (${model.threadList.threads.length})`,
    body: h.main(
      [h.Class('app')],
      [headingView(h), h.p([h.Id('connection')], [`connection ${status.connectionId} · generation ${status.generation}`]), children.threadList.view(model, h)],
    ),
  }
}

export const threadsApplication = placements.runtime({
  Model: Shell.Model,
  initial: { connectionId: '', generation: 0 },
  update: placements.update((model, message) =>
    Match.valueTags(message, { ReceivedConnection: ({ connectionId, generation }) => ({ model: { ...model, connectionId, generation } }) }),
  ),
  subscriptions: ownSubscriptions,
  view,
})

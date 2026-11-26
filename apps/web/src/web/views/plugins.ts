import { HistoryEntry, PluginEvent, pluginsHistory, pluginsOutcomes, ReloadOutcome } from '@maocode/plugin-host/contracts'
import { Effect, Schema, Stream } from 'effect'
import { Command, Subscription } from 'foldkit'
import { defineMessageUnion } from 'foldkit/message'
import { Bundle } from 'foldkit-bundle'
import { describeError } from '../errors.ts'
import { KernelClient } from '../kernel-client.ts'
import { placeable } from './lazy-bundle.ts'

const Model = Schema.Struct({
  entries: Schema.Array(HistoryEntry),
  restoreFiles: Schema.Boolean,
  generation: Schema.Number,
  changed: Schema.Array(Schema.String),
  lastOutcome: Schema.NullOr(ReloadOutcome),
  error: Schema.String,
})
export type Model = typeof Model.Type

export const Message = defineMessageUnion({
  ToggleRestoreFiles: {},
  LoadHistory: {},
  ReceivedHistory: { entries: Schema.Array(HistoryEntry) },
  Revert: { to: Schema.Number },
  Reverted: { outcome: ReloadOutcome },
  ReceivedOutcome: { event: PluginEvent },
  ReceivedGeneration: { generation: Schema.Number, changed: Schema.Array(Schema.String) },
  Install: {},
  Failed: { message: Schema.String },
})
export type Message = typeof Message.Type

/** What Settings › Plugins tells the shell: its empty list's "Install a plugin" opens the manager's install form. */
export const OpenedInstall = Schema.TaggedStruct('OpenedInstall', {})
export type PluginsOut = typeof OpenedInstall.Type

export const LoadHistory = Command.define('LoadHistory', {
  messages: [Message.ReceivedHistory, Message.Failed],
  execute: KernelClient.use(client => client.invoke(pluginsHistory, {})).pipe(
    Effect.map(entries => Message.ReceivedHistory({ entries })),
    Effect.catch(error => Effect.succeed(Message.Failed({ message: describeError(error) }))),
  ),
})

const subscriptions = () =>
  Subscription.make<Model, Message, KernelClient>()(entry => ({
    outcomes: entry(
      {},
      {
        modelToDependencies: () => ({}),
        dependenciesToStream: () =>
          Stream.unwrap(KernelClient.use(client => Effect.succeed(client.stream(pluginsOutcomes, {})))).pipe(
            Stream.map(event => Message.ReceivedOutcome({ event })),
            Stream.catch(error => Stream.make(Message.Failed({ message: describeError(error) }))),
          ),
      },
    ),
    generations: entry(
      {},
      {
        modelToDependencies: () => ({}),
        dependenciesToStream: () =>
          Stream.unwrap(KernelClient.use(client => Effect.succeed(client.generations))).pipe(
            Stream.map(info => Message.ReceivedGeneration({ generation: info.id, changed: info.changes.changed })),
            Stream.catch(error => Stream.make(Message.Failed({ message: describeError(error) }))),
          ),
      },
    ),
  }))

/**
 * Plugin history as a UI contribution: the load attempts, automatic/raw reverts, and the generation the page sees. Its
 * update and view load with the settings chunk (`plugins-body.ts`), not with the page.
 */
export const Plugins = placeable(
  Bundle.lazy(
    {
      name: 'Plugins',
      Model,
      Message,
      init: () => ({
        model: { entries: [], restoreFiles: false, generation: 0, changed: [], lastOutcome: null, error: '' },
        commands: [LoadHistory()],
      }),
      subscriptions,
    },
    () => import('./plugins-body.ts').then(chunk => chunk.body),
  ),
)

export type PluginsModel = Model

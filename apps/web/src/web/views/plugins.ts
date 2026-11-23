import { HistoryEntry, PluginEvent, pluginsHistory, pluginsOutcomes, pluginsRevert, ReloadOutcome } from '@maocode/plugin-host'
import { Effect, Schema, Stream } from 'effect'
import { Command, Subscription, type Update } from 'foldkit'
import { defineMessageUnion } from 'foldkit/message'
import { defineView } from 'foldkit/submodel'
import type { HtmlBuilder } from 'foldkit/html'
import { Bundle } from 'foldkit-bundle'
import { Button, Recipes } from 'foldkit-mixins-ui'
import { describeError } from '../errors.ts'
import { KernelClient } from '../kernel-client.ts'

const Model = Schema.Struct({
  entries: Schema.Array(HistoryEntry),
  restoreFiles: Schema.Boolean,
  generation: Schema.Number,
  changed: Schema.Array(Schema.String),
  lastOutcome: Schema.NullOr(ReloadOutcome),
  error: Schema.String,
})
type Model = typeof Model.Type

const Message = defineMessageUnion({
  ToggleRestoreFiles: {},
  LoadHistory: {},
  ReceivedHistory: { entries: Schema.Array(HistoryEntry) },
  Revert: { to: Schema.Number },
  Reverted: { outcome: ReloadOutcome },
  ReceivedOutcome: { event: PluginEvent },
  ReceivedGeneration: { generation: Schema.Number, changed: Schema.Array(Schema.String) },
  Failed: { message: Schema.String },
})
type Message = typeof Message.Type

const LoadHistory = Command.define('LoadHistory', {
  messages: [Message.ReceivedHistory, Message.Failed],
  execute: KernelClient.use(client => client.invoke(pluginsHistory, {})).pipe(
    Effect.map(entries => Message.ReceivedHistory({ entries })),
    Effect.catch(error => Effect.succeed(Message.Failed({ message: describeError(error) }))),
  ),
})

const RevertEntry = Command.define('RevertEntry', {
  args: { to: Schema.Number, restoreFiles: Schema.Boolean },
  messages: [Message.Reverted, Message.Failed],
  execute: ({ to, restoreFiles }: { readonly to: number; readonly restoreFiles: boolean }) =>
    KernelClient.use(client => client.invoke(pluginsRevert, { to, restoreFiles })).pipe(
      Effect.map(outcome => Message.Reverted({ outcome })),
      Effect.catch(error => Effect.succeed(Message.Failed({ message: describeError(error) }))),
    ),
})

const outcomeText = (outcome: ReloadOutcome): string => {
  switch (outcome._tag) {
    case 'Reloaded':
      return `reloaded entry ${outcome.entry}: generation ${outcome.generation}`
    case 'Unchanged':
      return 'unchanged'
    case 'Kept':
      return `kept the previous version: ${outcome.reason}`
    case 'Reverted':
      return `serving entry ${outcome.entry}: ${outcome.reason}`
  }
}

const update = (model: Model, message: Message) =>
  Message.match<Update.Return<Model, Message, KernelClient>>(message, {
    ToggleRestoreFiles: () => ({ model: { ...model, restoreFiles: !model.restoreFiles } }),
    LoadHistory: () => ({ model, commands: [LoadHistory()] }),
    ReceivedHistory: ({ entries }) => ({ model: { ...model, entries, error: '' } }),
    Revert: ({ to }) => ({ model, commands: [RevertEntry({ to, restoreFiles: model.restoreFiles })] }),
    Reverted: ({ outcome }) => ({ model: { ...model, lastOutcome: outcome, error: '' }, commands: [LoadHistory()] }),
    ReceivedOutcome: ({ event }) => ({ model: { ...model, lastOutcome: event.outcome }, commands: [LoadHistory()] }),
    ReceivedGeneration: ({ generation, changed }) => ({ model: { ...model, generation, changed } }),
    Failed: ({ message: error }) => ({ model: { ...model, error } }),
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

const RevertStyle = Recipes.Button.style({})

const entryView = (entry: HistoryEntry, h: HtmlBuilder<Message>) =>
  h.keyed('li')(
    entry.id,
    [h.Class('plugin-entry')],
    [
      h.span([h.Class('plugin-status')], [`#${entry.id} ${entry.status}`]),
      h.span([h.Class('plugin-reason')], [entry.reason ?? '']),
      Button.view(
        {
          label: 'Revert',
          style: RevertStyle,
          disabled: entry.status === 'active',
          onClick: Message.Revert({ to: entry.id }),
          attributes: { button: [h.Id(`revert-${entry.id}`)] },
        },
        h,
      ),
    ],
  )

const view = defineView<Model, Message>((model, h) =>
  h.section(
    [h.Id('plugins'), h.Class('panel')],
    [
      h.h2([], ['Plugins']),
      h.p([h.Id('plugin-generation')], [`generation ${model.generation}${model.changed.length === 0 ? '' : ` · changed: ${model.changed.join(', ')}`}`]),
      h.div(
        [h.Class('checkbox-row')],
        [
          h.input([h.Type('checkbox'), h.Id('restore-files'), h.Checked(model.restoreFiles), h.OnClick(Message.ToggleRestoreFiles())]),
          h.label([h.For('restore-files')], ['Restore plugin files on disk']),
        ],
      ),
      model.entries.length === 0
        ? h.p([h.Id('plugins-empty')], ['No plugin versions yet.'])
        : h.ul(
            [h.Id('plugin-history')],
            model.entries.map(entry => entryView(entry, h)),
          ),
      model.lastOutcome === null ? h.p([h.Id('plugin-outcome')], []) : h.p([h.Id('plugin-outcome')], [outcomeText(model.lastOutcome)]),
      model.error === '' ? h.p([h.Id('plugins-error')], []) : h.p([h.Id('plugins-error'), h.Role('alert')], [model.error]),
    ],
  ),
)

/** Plugin history as a UI contribution: the load attempts, automatic/raw reverts, and the generation the page sees. */
export const Plugins = Bundle.make('Plugins', {
  Model,
  Message,
  init: () => ({
    model: { entries: [], restoreFiles: false, generation: 0, changed: [], lastOutcome: null, error: '' },
    commands: [LoadHistory()],
  }),
  update,
  subscriptions,
  view,
})

export type PluginsModel = Model

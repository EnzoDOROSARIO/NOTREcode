import { configChanges, configGet, configSchema, EffectiveSetting, ImportResult, PluginSettings } from '@maocode/config/contracts'
import { Effect, Schema, Stream } from 'effect'
import { Command, Subscription } from 'foldkit'
import { defineMessageUnion } from 'foldkit/message'
import { Bundle } from 'foldkit-bundle'
import { describeError } from '../errors.ts'
import { KernelClient } from '../kernel-client.ts'
import { placeable } from './lazy-bundle.ts'

export const Model = Schema.Struct({
  plugins: Schema.Array(PluginSettings),
  settings: Schema.Array(EffectiveSetting),
  query: Schema.String,
  modifiedOnly: Schema.Boolean,
  /** Text a field holds while it is edited, by key; committed on change (Enter or leaving the field). */
  drafts: Schema.Record(Schema.String, Schema.String),
  /** A refused value's reason, under its row. */
  errors: Schema.Record(Schema.String, Schema.String),
  notice: Schema.String,
  exported: Schema.String,
  importText: Schema.String,
  preview: Schema.NullOr(ImportResult),
  error: Schema.String,
})
export type Model = typeof Model.Type

export const Message = defineMessageUnion({
  Loaded: { plugins: Schema.Array(PluginSettings), settings: Schema.Array(EffectiveSetting) },
  Typed: { value: Schema.String },
  ToggledModified: {},
  Drafted: { key: Schema.String, value: Schema.String },
  Committed: { key: Schema.String, value: Schema.String },
  Reset: { key: Schema.String },
  Saved: { key: Schema.String, notice: Schema.String },
  Refused: { key: Schema.String, message: Schema.String },
  Export: {},
  Exported: { text: Schema.String },
  ImportTyped: { value: Schema.String },
  Preview: {},
  Previewed: { result: ImportResult },
  Apply: {},
  Changed: {},
  Failed: { message: Schema.String },
})
export type Message = typeof Message.Type

export const Load = Command.define('LoadConfig', {
  messages: [Message.Loaded, Message.Failed],
  execute: KernelClient.use(client => Effect.all([client.invoke(configSchema, {}), client.invoke(configGet, {})], { concurrency: 'unbounded' })).pipe(
    Effect.map(([schema, values]) => Message.Loaded({ plugins: schema.plugins, settings: values.settings })),
    Effect.catch(error => Effect.succeed(Message.Failed({ message: describeError(error) }))),
  ),
})

/** Another client's write (the CLI over the transport, an agent) reloads the page's view of the settings. */
const subscriptions = () =>
  Subscription.make<Model, Message, KernelClient>()(entry => ({
    changes: entry(
      {},
      {
        modelToDependencies: () => ({}),
        dependenciesToStream: () =>
          Stream.unwrap(KernelClient.use(client => Effect.succeed(client.stream(configChanges, {})))).pipe(
            Stream.map(() => Message.Changed()),
            Stream.catch(() => Stream.empty),
          ),
      },
    ),
  }))

/**
 * Settings > General: every plugin's settings as forms from their Schemas, what differs from the defaults, export and
 * import. Its update and view load with the settings chunk (`config-body.ts`).
 */
export const ConfigView = placeable(
  Bundle.lazy(
    {
      name: 'Config',
      Model,
      Message,
      init: () => ({
        model: {
          plugins: [],
          settings: [],
          query: '',
          modifiedOnly: false,
          drafts: {},
          errors: {},
          notice: '',
          exported: '',
          importText: '',
          preview: null,
          error: '',
        },
        commands: [Load()],
      }),
      subscriptions,
    },
    () => import('./config-body.ts').then(chunk => chunk.body),
  ),
)

export type ConfigModel = Model

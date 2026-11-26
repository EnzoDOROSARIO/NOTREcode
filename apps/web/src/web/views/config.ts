import type * as Contracts from '@maocode/config/contracts'
import { Effect, Schema, Stream } from 'effect'
import { Subscription } from 'foldkit'
import { defineMessageUnion } from 'foldkit/message'
import { Bundle } from 'foldkit-bundle'
import { KernelClient } from '../kernel-client.ts'
import { contractValue } from './contract-value.ts'
import { placeable } from './lazy-bundle.ts'

const PluginSettings = contractValue<Contracts.PluginSettings>('PluginSettings')
const EffectiveSetting = contractValue<Contracts.EffectiveSetting>('EffectiveSetting')
const ImportResult = contractValue<Contracts.ImportResult>('ImportResult')

export const Model = Schema.Struct({
  /** Settings opened once: the values were read and other clients' writes reload them. */
  opened: Schema.Boolean,
  plugins: Schema.Array(PluginSettings),
  settings: Schema.Array(EffectiveSetting),
  query: Schema.String,
  modifiedOnly: Schema.Boolean,
  /** Text a field holds while it is edited, by key; committed on change (Enter or leaving the field). */
  drafts: Schema.Record(Schema.String, Schema.String),
  /** A refused value's reason, under its row. */
  errors: Schema.Record(Schema.String, Schema.String),
  /** A setting's whole value as the form last edited it, until the next read: a second edit builds on the first. */
  pending: Schema.Record(Schema.String, Schema.Json),
  notice: Schema.String,
  exported: Schema.String,
  importText: Schema.String,
  preview: Schema.NullOr(ImportResult),
  error: Schema.String,
})
export type Model = typeof Model.Type

export const Message = defineMessageUnion({
  /** Settings opened: read the registry and the effective values (the body's `LoadConfig`). */
  Load: {},
  Loaded: { plugins: Schema.Array(PluginSettings), settings: Schema.Array(EffectiveSetting) },
  Typed: { value: Schema.String },
  ToggledModified: {},
  Drafted: { key: Schema.String, value: Schema.String },
  Committed: { key: Schema.String, value: Schema.String },
  /** Text typed into the field at `path` inside a setting (an object's field, a list item, a record entry). */
  EditedAt: { key: Schema.String, path: Schema.Array(Schema.String), text: Schema.String },
  /** The field at `path` left or Enter pressed: its text becomes the value its Schema takes, then the setting is saved. */
  CommittedAt: { key: Schema.String, path: Schema.Array(Schema.String), text: Schema.String },
  /** A switch, select, add or remove: the value at `path` is replaced and the setting saved. */
  SetAt: { key: Schema.String, path: Schema.Array(Schema.String), value: Schema.Json },
  /** A field's `(default)` entry: the value at `path` is taken back out and the setting saved. */
  UnsetAt: { key: Schema.String, path: Schema.Array(Schema.String) },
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

/** Another client's write (the CLI over the transport, an agent) reloads the page's view of the settings. */
const subscriptions = () =>
  Subscription.make<Model, Message, KernelClient>()(entry => ({
    changes: entry(
      { opened: Schema.Boolean },
      {
        modelToDependencies: model => ({ opened: model.opened }),
        dependenciesToStream: ({ opened }) =>
          !opened
            ? Stream.empty
            : Stream.unwrap(
                Effect.promise(() => import('@maocode/config/contracts')).pipe(
                  Effect.flatMap(contracts => KernelClient.use(client => Effect.succeed(client.stream(contracts.configChanges, {})))),
                ),
              ).pipe(
                Stream.map(() => Message.Changed()),
                Stream.catch(() => Stream.empty),
              ),
      },
    ),
  }))

/**
 * Settings > General: every plugin's settings as forms from their Schemas, what differs from the defaults, export and
 * import. Its update, view and the config contract load when Settings first opens (`Load`, `config-body.ts`).
 */
export const ConfigView = placeable(
  Bundle.lazy(
    {
      name: 'Config',
      Model,
      Message,
      init: () => ({
        model: {
          opened: false,
          plugins: [],
          settings: [],
          query: '',
          modifiedOnly: false,
          drafts: {},
          errors: {},
          pending: {},
          notice: '',
          exported: '',
          importText: '',
          preview: null,
          error: '',
        },
        commands: [],
      }),
      subscriptions,
    },
    () => import('./config-body.ts').then(chunk => chunk.body),
  ),
)

export type ConfigModel = Model

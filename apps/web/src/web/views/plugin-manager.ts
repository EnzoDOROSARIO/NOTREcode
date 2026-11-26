import type * as Contracts from '@maocode/plugin-manager/contracts'
import { Effect, Schema, Stream } from 'effect'
import { Subscription } from 'foldkit'
import { defineMessageUnion } from 'foldkit/message'
import { Bundle } from 'foldkit-bundle'
import { describeError } from '../errors.ts'
import { KernelClient } from '../kernel-client.ts'
import { contractValue } from './contract-value.ts'
import { placeable } from './lazy-bundle.ts'

const PluginSummary = contractValue<Contracts.PluginSummary>('PluginSummary')
const PackSummary = contractValue<Contracts.PackSummary>('PackSummary')
const PluginDetail = contractValue<Contracts.PluginDetail>('PluginDetail')
const PackPlan = contractValue<Contracts.PackPlan>('PackPlan')

export const Model = Schema.Struct({
  /** Settings opened once: the list was read and other clients' changes reload it. */
  opened: Schema.Boolean,
  plugins: Schema.Array(PluginSummary),
  packs: Schema.Array(PackSummary),
  query: Schema.String,
  /** The plugin whose info sheet is open; `''` shows the list. */
  selected: Schema.String,
  detail: Schema.NullOr(PluginDetail),
  /** The config as the form has edited it, until it is saved: a second edit builds on the first. */
  pending: Schema.NullOr(Schema.Json),
  /** Field text by path (`a/0/b`) while it is edited. */
  drafts: Schema.Record(Schema.String, Schema.String),
  /** A refused config's issues, by property (`''` for the whole value). */
  fieldErrors: Schema.Record(Schema.String, Schema.String),
  installOpen: Schema.Boolean,
  installSource: Schema.String,
  installPath: Schema.String,
  /** The permissions the plugin being installed asks for, waiting for the user to grant them; empty when none are pending. */
  installGrant: Schema.Array(Schema.String),
  /** A destructive action waiting for its second click: `remove`, or `pack:<name>`. */
  confirming: Schema.String,
  /** What installing or updating a pack would do, shown before it is applied. */
  packPlan: Schema.NullOr(PackPlan),
  /** How the plan was asked for: a pack name, or a source (a directory, a Claude Code plugin, a git URL) typed in. */
  packTarget: Schema.Struct({ name: Schema.String, source: Schema.String, update: Schema.Boolean }),
  packSource: Schema.String,
  busy: Schema.Boolean,
  /** What the last change wrote and loaded. */
  notice: Schema.String,
  error: Schema.String,
})
export type Model = typeof Model.Type

export const Message = defineMessageUnion({
  Load: {},
  Loaded: { plugins: Schema.Array(PluginSummary), packs: Schema.Array(PackSummary) },
  Typed: { value: Schema.String },
  Toggled: { id: Schema.String, enabled: Schema.Boolean },
  Opened: { id: Schema.String },
  ReceivedDetail: { detail: PluginDetail },
  Closed: {},
  /** Text typed into the field at `path` of the config (a property, a list item, a record entry). */
  EditedAt: { path: Schema.Array(Schema.String), text: Schema.String },
  /** The field at `path` left or Enter pressed: its text becomes the value its Schema takes. */
  CommittedAt: { path: Schema.Array(Schema.String), text: Schema.String },
  /** A switch, select, add or remove: the value at `path` is replaced. */
  SetAt: { path: Schema.Array(Schema.String), value: Schema.Json },
  /** A field's `(default)` entry: the value at `path` is taken back out. */
  UnsetAt: { path: Schema.Array(Schema.String) },
  SavedConfig: {},
  ResetConfig: {},
  Refused: { fieldErrors: Schema.Record(Schema.String, Schema.String), message: Schema.String },
  OpenedInstall: {},
  ClosedInstall: {},
  SourceTyped: { value: Schema.String },
  PathTyped: { value: Schema.String },
  Install: {},
  AskedGrant: { missing: Schema.Array(Schema.String) },
  GrantInstall: {},
  AskedConfirm: { what: Schema.String },
  CancelledConfirm: {},
  Remove: {},
  PreviewPack: { name: Schema.String, source: Schema.String, update: Schema.Boolean },
  ReceivedPlan: { plan: PackPlan, name: Schema.String, source: Schema.String, update: Schema.Boolean },
  ClosedPlan: {},
  PackSourceTyped: { value: Schema.String },
  ApplyPack: {},
  RemovePack: { name: Schema.String },
  Changed: { notice: Schema.String, open: Schema.String },
  Failed: { message: Schema.String },
})
export type Message = typeof Message.Type

const subscriptions = () =>
  Subscription.make<Model, Message, KernelClient>()(entry => ({
    // Another client (the CLI, an agent, a file edit picked up by the host) changing plugins is a new generation.
    generations: entry(
      { opened: Schema.Boolean },
      {
        modelToDependencies: model => ({ opened: model.opened }),
        dependenciesToStream: ({ opened }) =>
          !opened
            ? Stream.empty
            : Stream.unwrap(KernelClient.use(client => Effect.succeed(client.generations))).pipe(
                Stream.drop(1),
                Stream.map(() => Message.Load()),
                Stream.catch(error => Stream.make(Message.Failed({ message: describeError(error) }))),
              ),
      },
    ),
  }))

/**
 * Settings > Plugins: every plugin with its switch, a search, an info sheet with the config form its Schema generates,
 * install from a directory, git URL or npm package, and packs. Every change is a plugin-manager operation and the page
 * says what it wrote and which plugins the new generation loaded. Its update, view and the plugin-manager contract load
 * when Settings first opens (`Load`, `plugin-manager-body.ts`).
 */
export const PluginManager = placeable(
  Bundle.lazy(
    {
      name: 'PluginManager',
      Model,
      Message,
      init: () => ({
        model: {
          opened: false,
          plugins: [],
          packs: [],
          query: '',
          selected: '',
          detail: null,
          pending: null,
          drafts: {},
          fieldErrors: {},
          installOpen: false,
          installSource: '',
          installPath: '',
          installGrant: [],
          confirming: '',
          packPlan: null,
          packTarget: { name: '', source: '', update: false },
          packSource: '',
          busy: false,
          notice: '',
          error: '',
        },
        commands: [],
      }),
      subscriptions,
    },
    () => import('./plugin-manager-body.ts').then(chunk => chunk.body),
  ),
)

export type PluginManagerModel = Model

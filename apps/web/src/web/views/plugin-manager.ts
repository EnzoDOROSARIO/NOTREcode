import {
  type FileChange,
  type GenerationChange,
  PackPlan,
  PackSummary,
  packsInstall,
  packsList,
  packsPreview,
  packsRemove,
  packsUpdate,
  PluginDetail,
  PluginSummary,
  pluginsConfigure,
  pluginsDisable,
  pluginsEnable,
  pluginsInfo,
  pluginsInstall,
  pluginsList,
  pluginsRemove,
} from '@maocode/plugin-manager/contracts'
import { Effect, Schema, Stream } from 'effect'
import { Command, Subscription, type Update } from 'foldkit'
import type { Html, HtmlBuilder } from 'foldkit/html'
import { defineMessageUnion } from 'foldkit/message'
import { defineView } from 'foldkit/submodel'
import { Bundle } from 'foldkit-bundle'
import { Button, Recipes } from 'foldkit-mixins-ui'
import { classes, inlineError, settingsNote, settingsPanel, truncate } from '../design/common.ts'
import { css } from '../design/css.ts'
import { describeError } from '../errors.ts'
import { icon } from '../icons.ts'
import { KernelClient } from '../kernel-client.ts'

const Model = Schema.Struct({
  plugins: Schema.Array(PluginSummary),
  packs: Schema.Array(PackSummary),
  query: Schema.String,
  /** The plugin whose info sheet is open; `''` shows the list. */
  selected: Schema.String,
  detail: Schema.NullOr(PluginDetail),
  /** Config field text by property while the form is edited. */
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
type Model = typeof Model.Type

const Message = defineMessageUnion({
  Load: {},
  Loaded: { plugins: Schema.Array(PluginSummary), packs: Schema.Array(PackSummary) },
  Typed: { value: Schema.String },
  Toggled: { id: Schema.String, enabled: Schema.Boolean },
  Opened: { id: Schema.String },
  ReceivedDetail: { detail: PluginDetail },
  Closed: {},
  Drafted: { key: Schema.String, value: Schema.String },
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
type Message = typeof Message.Type

const fileName = (file: string) => file.split('/').slice(-2).join('/')

/** One line saying what a change wrote and which plugins the new generation added, removed or changed. */
const changeNotice = (verb: string, files: ReadonlyArray<FileChange>, generation: GenerationChange | null) => {
  const plugins =
    generation === null ? [] : [...generation.added.map(id => `+${id}`), ...generation.removed.map(id => `−${id}`), ...generation.changed.map(id => `~${id}`)]
  return [
    verb,
    ...files.map(file => `${fileName(file.file)}: ${file.change}`),
    ...(generation === null ? [] : [`generation ${generation.generation}${plugins.length === 0 ? '' : ` ${plugins.join(' ')}`}`]),
  ].join(' · ')
}

const failed = (error: unknown) => Effect.succeed(Message.Failed({ message: describeError(error) }))

const LoadAll = Command.define('LoadPlugins', {
  messages: [Message.Loaded, Message.Failed],
  execute: Effect.gen(function* () {
    const client = yield* KernelClient
    const [plugins, packs] = yield* Effect.all([client.invoke(pluginsList, {}), client.invoke(packsList, {})], { concurrency: 'unbounded' })
    return Message.Loaded({ plugins, packs })
  }).pipe(Effect.catch(failed)),
})

const LoadDetail = Command.define('LoadPluginDetail', {
  args: { id: Schema.String },
  messages: [Message.ReceivedDetail, Message.Failed],
  execute: ({ id }: { readonly id: string }) =>
    KernelClient.use(client => client.invoke(pluginsInfo, { id })).pipe(
      Effect.map(detail => Message.ReceivedDetail({ detail })),
      Effect.catch(failed),
    ),
})

const SetEnabled = Command.define('SetPluginEnabled', {
  args: { id: Schema.String, enabled: Schema.Boolean, open: Schema.String },
  messages: [Message.Changed, Message.Failed],
  execute: (args: { readonly id: string; readonly enabled: boolean; readonly open: string }) =>
    KernelClient.use(client => client.invoke(args.enabled ? pluginsEnable : pluginsDisable, { id: args.id })).pipe(
      Effect.map(result =>
        Message.Changed({ notice: changeNotice(`${args.enabled ? 'Enabled' : 'Disabled'} ${result.id}`, result.files, result.generation), open: args.open }),
      ),
      Effect.catch(failed),
    ),
})

const Configure = Command.define('ConfigurePlugin', {
  args: { id: Schema.String, config: Schema.NullOr(Schema.Json) },
  messages: [Message.Changed, Message.Refused, Message.Failed],
  execute: (args: { readonly id: string; readonly config: Schema.Json | null }) =>
    KernelClient.use(client => client.invoke(pluginsConfigure, { id: args.id, config: args.config })).pipe(
      Effect.map(result => Message.Changed({ notice: changeNotice(`Saved ${result.id}`, result.files, result.generation), open: args.id })),
      Effect.catchTag('PluginConfigInvalid', error =>
        Effect.succeed(
          Message.Refused({
            fieldErrors: Object.fromEntries(error.issues.map(issue => [issue.path.split('.')[0] ?? '', issue.message])),
            message: `${error.message} — ${error.hint}`,
          }),
        ),
      ),
      Effect.catch(failed),
    ),
})

const Install = Command.define('InstallPlugin', {
  args: { source: Schema.String, path: Schema.String, grant: Schema.Array(Schema.String) },
  messages: [Message.Changed, Message.AskedGrant, Message.Failed],
  execute: (args: { readonly source: string; readonly path: string; readonly grant: ReadonlyArray<string> }) =>
    KernelClient.use(client =>
      client.invoke(pluginsInstall, {
        source: args.source,
        ...(args.path === '' ? {} : { path: args.path }),
        ...(args.grant.length === 0 ? {} : { grant: args.grant }),
      }),
    ).pipe(
      Effect.map(result =>
        Message.Changed({ notice: changeNotice(`Installed ${result.id} ${result.version}`, result.files, result.generation), open: result.id }),
      ),
      // The plugin asks for permissions: list them in the dialog and install only once the user grants them.
      Effect.catchTag('PluginPermissionsMissing', error => Effect.succeed(Message.AskedGrant({ missing: [...args.grant, ...error.missing] }))),
      Effect.catch(failed),
    ),
})

const Remove = Command.define('RemovePlugin', {
  args: { id: Schema.String },
  messages: [Message.Changed, Message.Failed],
  execute: ({ id }: { readonly id: string }) =>
    KernelClient.use(client => client.invoke(pluginsRemove, { id, confirm: true })).pipe(
      Effect.map(result => Message.Changed({ notice: changeNotice(`Removed ${result.id}`, result.files, result.generation), open: '' })),
      Effect.catch(failed),
    ),
})

type PackTarget = { readonly name: string; readonly source: string; readonly update: boolean }

/** A typed source wins over a name: a directory, a Claude Code plugin folder or marketplace, a git URL. */
const selectorOf = (target: PackTarget) => (target.source === '' ? { name: target.name } : { source: target.source })

const PreviewPack = Command.define('PreviewPack', {
  args: { name: Schema.String, source: Schema.String, update: Schema.Boolean },
  messages: [Message.ReceivedPlan, Message.Failed],
  execute: (target: PackTarget) =>
    KernelClient.use(client => client.invoke(packsPreview, selectorOf(target))).pipe(
      Effect.map(plan => Message.ReceivedPlan({ plan, name: target.name, source: target.source, update: target.update })),
      Effect.catch(failed),
    ),
})

const ApplyPack = Command.define('ApplyPack', {
  args: { name: Schema.String, source: Schema.String, update: Schema.Boolean },
  messages: [Message.Changed, Message.Failed],
  execute: (target: PackTarget) =>
    KernelClient.use(client =>
      target.update
        ? client.invoke(packsUpdate, { name: target.name, ...(target.source === '' ? {} : { source: target.source }), confirm: true })
        : client.invoke(packsInstall, { ...selectorOf(target), confirm: true }),
    ).pipe(
      Effect.map(result =>
        Message.Changed({
          notice: changeNotice(
            `${target.update ? 'Updated' : 'Installed'} pack ${result.pack} (${result.items.filter(item => item.action !== 'unchanged' && item.action !== 'skip').length} items)`,
            result.files,
            result.generation,
          ),
          open: '',
        }),
      ),
      Effect.catch(failed),
    ),
})

const RemovePack = Command.define('RemovePack', {
  args: { name: Schema.String },
  messages: [Message.Changed, Message.Failed],
  execute: ({ name }: { readonly name: string }) =>
    KernelClient.use(client => client.invoke(packsRemove, { name, confirm: true })).pipe(
      Effect.map(result =>
        Message.Changed({
          notice: changeNotice(`Removed pack ${result.pack} (${result.items.length} items reverted)`, result.files, result.generation),
          open: '',
        }),
      ),
      Effect.catch(failed),
    ),
})

/** The JSON Schema of one config property, as far as the form needs it. */
const FieldSchema = Schema.Struct({
  type: Schema.optionalKey(Schema.String),
  enum: Schema.optionalKey(Schema.Array(Schema.Json)),
  description: Schema.optionalKey(Schema.String),
})
const ObjectSchema = Schema.Struct({
  properties: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
  required: Schema.optionalKey(Schema.Array(Schema.String)),
})
const decodeField = Schema.decodeUnknownOption(FieldSchema)
const decodeObject = Schema.decodeUnknownOption(ObjectSchema)
const isRecord = Schema.is(Schema.Record(Schema.String, Schema.Json))

export interface ConfigField {
  readonly key: string
  readonly kind: 'boolean' | 'enum' | 'string' | 'number' | 'json'
  readonly options: ReadonlyArray<string>
  readonly description: string
  readonly required: boolean
}

/** The form a plugin's config Schema generates: one field per top-level property, JSON for anything nested. */
export const configFields = (schema: Schema.Json | null): ReadonlyArray<ConfigField> => {
  const decoded = decodeObject(schema)
  if (decoded._tag === 'None') return []
  const required = new Set(decoded.value.required ?? [])
  return Object.entries(decoded.value.properties ?? {}).map(([key, property]): ConfigField => {
    const field = decodeField(property)
    const type = field._tag === 'Some' ? field.value.type : undefined
    const values = field._tag === 'Some' ? (field.value.enum ?? []) : []
    const description = field._tag === 'Some' ? (field.value.description ?? '') : ''
    const base = { key, options: [], description, required: required.has(key) }
    if (values.length > 0) return { ...base, kind: 'enum', options: values.map(value => (typeof value === 'string' ? value : JSON.stringify(value))) }
    if (type === 'boolean') return { ...base, kind: 'boolean' }
    if (type === 'string') return { ...base, kind: 'string' }
    if (type === 'integer' || type === 'number') return { ...base, kind: 'number' }
    return { ...base, kind: 'json' }
  })
}

const fieldText = (field: ConfigField, value: Schema.Json | undefined) =>
  value === undefined || value === null
    ? ''
    : field.kind === 'json'
      ? JSON.stringify(value, null, 2)
      : typeof value === 'string'
        ? value
        : JSON.stringify(value)

/** The config object the form describes; a field left empty is left out (the plugin's default applies). */
export const configFromForm = (
  fields: ReadonlyArray<ConfigField>,
  current: Schema.Json | null,
  drafts: Readonly<Record<string, string>>,
): { readonly config: Schema.Json; readonly errors: Readonly<Record<string, string>> } => {
  const base = isRecord(current) ? current : {}
  const entries: Array<readonly [string, Schema.Json]> = []
  const errors: Record<string, string> = {}
  for (const field of fields) {
    const text = drafts[field.key] ?? fieldText(field, base[field.key])
    if (text.trim() === '') continue
    if (field.kind === 'boolean') entries.push([field.key, text === 'true'])
    else if (field.kind === 'number') {
      const number = Number(text)
      if (Number.isNaN(number)) errors[field.key] = 'Expected a number'
      else entries.push([field.key, number])
    } else if (field.kind === 'json') {
      const parsed = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json))(text)
      if (parsed._tag === 'None') errors[field.key] = 'Expected JSON'
      else entries.push([field.key, parsed.value])
    } else entries.push([field.key, text])
  }
  return { config: Object.fromEntries(entries), errors }
}

const update = (model: Model, message: Message) =>
  Message.match<Update.Return<Model, Message, KernelClient>>(message, {
    Load: () => ({ model, commands: [LoadAll()] }),
    Loaded: ({ plugins, packs }) => ({ model: { ...model, plugins, packs, busy: false } }),
    Typed: ({ value }) => ({ model: { ...model, query: value } }),
    Toggled: ({ id, enabled }) => ({ model: { ...model, busy: true, error: '' }, commands: [SetEnabled({ id, enabled, open: model.selected })] }),
    Opened: ({ id }) => ({
      model: { ...model, selected: id, detail: null, drafts: {}, fieldErrors: {}, confirming: '', error: '' },
      commands: [LoadDetail({ id })],
    }),
    ReceivedDetail: ({ detail }) => ({ model: model.selected === detail.id ? { ...model, detail, busy: false } : model }),
    Closed: () => ({ model: { ...model, selected: '', detail: null, drafts: {}, fieldErrors: {}, confirming: '' } }),
    Drafted: ({ key, value }) => ({ model: { ...model, drafts: { ...model.drafts, [key]: value } } }),
    SavedConfig: () => {
      if (model.detail === null) return { model }
      const form = configFromForm(configFields(model.detail.configSchema), model.detail.config, model.drafts)
      if (Object.keys(form.errors).length > 0) return { model: { ...model, fieldErrors: form.errors } }
      return { model: { ...model, busy: true, fieldErrors: {}, error: '' }, commands: [Configure({ id: model.detail.id, config: form.config })] }
    },
    ResetConfig: () =>
      model.detail === null
        ? { model }
        : { model: { ...model, busy: true, drafts: {}, fieldErrors: {} }, commands: [Configure({ id: model.detail.id, config: null })] },
    Refused: ({ fieldErrors, message: error }) => ({ model: { ...model, busy: false, fieldErrors, error } }),
    OpenedInstall: () => ({ model: { ...model, installOpen: true, error: '' } }),
    ClosedInstall: () => ({ model: { ...model, installOpen: false, installGrant: [] } }),
    SourceTyped: ({ value }) => ({ model: { ...model, installSource: value, installGrant: [] } }),
    PathTyped: ({ value }) => ({ model: { ...model, installPath: value, installGrant: [] } }),
    Install: () =>
      model.installSource.trim() === ''
        ? { model }
        : {
            model: { ...model, busy: true, error: '' },
            commands: [Install({ source: model.installSource.trim(), path: model.installPath.trim(), grant: [] })],
          },
    AskedGrant: ({ missing }) => ({ model: { ...model, busy: false, installGrant: missing } }),
    GrantInstall: () => ({
      model: { ...model, busy: true, error: '' },
      commands: [Install({ source: model.installSource.trim(), path: model.installPath.trim(), grant: model.installGrant })],
    }),
    AskedConfirm: ({ what }) => ({ model: { ...model, confirming: what } }),
    CancelledConfirm: () => ({ model: { ...model, confirming: '' } }),
    Remove: () => (model.detail === null ? { model } : { model: { ...model, busy: true, confirming: '' }, commands: [Remove({ id: model.detail.id })] }),
    PreviewPack: ({ name, source, update }) => ({
      model: { ...model, busy: true, confirming: '', error: '' },
      commands: [PreviewPack({ name, source, update })],
    }),
    ReceivedPlan: ({ plan, name, source, update }) => ({ model: { ...model, busy: false, packPlan: plan, packTarget: { name, source, update } } }),
    ClosedPlan: () => ({ model: { ...model, packPlan: null } }),
    PackSourceTyped: ({ value }) => ({ model: { ...model, packSource: value } }),
    ApplyPack: () => ({
      model: { ...model, busy: true },
      commands: [ApplyPack({ name: model.packTarget.name || (model.packPlan?.pack ?? ''), source: model.packTarget.source, update: model.packTarget.update })],
    }),
    RemovePack: ({ name }) => ({ model: { ...model, busy: true, confirming: '' }, commands: [RemovePack({ name })] }),
    Changed: ({ notice, open }) => {
      // An open sheet stays open on its plugin; an install opens the new plugin's sheet (its setup steps); a list toggle stays on the list.
      const sheet = open !== '' && (model.selected !== '' || model.installOpen) ? open : ''
      return {
        model: {
          ...model,
          notice,
          error: '',
          drafts: {},
          fieldErrors: {},
          installOpen: false,
          installSource: '',
          installPath: '',
          installGrant: [],
          packPlan: null,
          packSource: '',
          selected: sheet,
          detail: sheet === '' ? null : model.detail,
        },
        commands: [LoadAll(), ...(sheet === '' ? [] : [LoadDetail({ id: sheet })])],
      }
    },
    Failed: ({ message: error }) => ({ model: { ...model, busy: false, error } }),
  })

const subscriptions = () =>
  Subscription.make<Model, Message, KernelClient>()(entry => ({
    // Another client (the CLI, an agent, a file edit picked up by the host) changing plugins is a new generation.
    generations: entry(
      {},
      {
        modelToDependencies: () => ({}),
        dependenciesToStream: () =>
          Stream.unwrap(KernelClient.use(client => Effect.succeed(client.generations))).pipe(
            Stream.drop(1),
            Stream.map(() => Message.Load()),
            Stream.catch(error => Stream.make(Message.Failed({ message: describeError(error) }))),
          ),
      },
    ),
  }))

const fieldBase = {
  boxSizing: 'border-box',
  width: '100%',
  minHeight: '32px',
  paddingBlock: 0.5,
  paddingInline: 1,
  borderWidth: '1px',
  borderStyle: 'solid',
  borderColor: 'border',
  borderRadius: 'md',
  backgroundColor: 'bg-raised',
  color: 'fg',
  font: 'inherit',
  fontSize: 'md',
  _focus: { borderColor: 'border-strong' },
  phone: { minHeight: '44px' },
} as const

const dotBase = { flex: 'none', width: '8px', height: '8px', borderRadius: 'round' } as const

const dots = {
  enabled: css.class(dotBase, { backgroundColor: 'success' }),
  disabled: css.class(dotBase, { backgroundColor: 'border-strong' }),
  failed: css.class(dotBase, { backgroundColor: 'danger' }),
  pending: css.class(dotBase, { backgroundColor: 'warning' }),
}

const stepMarks = {
  done: css.class({ color: 'success-ink' }),
  todo: css.class({ color: 'fg-muted' }),
  unavailable: css.class({ color: 'fg-subtle' }),
}

const styles = {
  toolbar: css.class({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }),
  search: css.class(fieldBase, { flex: 1, width: 'auto', minWidth: '160px' }),
  field: css.class(fieldBase),
  json: css.class(fieldBase, { minHeight: '64px', fontFamily: 'mono', fontSize: 'sm' }),
  list: css.class({ margin: 0, padding: 0, borderWidth: '1px', borderStyle: 'solid', borderColor: 'border', borderRadius: 'lg', listStyle: 'none' }),
  row: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1.5,
    paddingBlock: 1,
    paddingInline: 1.5,
    '& + &': { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' },
  }),
  open: css.class({
    display: 'flex',
    flex: 1,
    alignItems: 'center',
    gap: 1.25,
    minWidth: 0,
    minHeight: '32px',
    padding: 0,
    border: 'none',
    backgroundColor: 'transparent',
    color: 'fg',
    font: 'inherit',
    textAlign: 'left',
    cursor: 'pointer',
    phone: { minHeight: '44px' },
  }),
  text: css.class({ display: 'flex', flexDirection: 'column', minWidth: 0, gap: 0.25 }),
  name: css.class({ fontSize: 'md', fontWeight: 'medium' }),
  meta: css.class({ color: 'fg-muted', fontSize: 'xs' }),
  switch: css.class({
    flex: 'none',
    width: '18px',
    height: '18px',
    margin: 0,
    accentColor: 'accent',
    cursor: 'pointer',
    phone: { width: '24px', height: '24px' },
  }),
  sheet: css.class({ display: 'flex', flexDirection: 'column', gap: 1.5 }),
  sheetHead: css.class({ display: 'flex', alignItems: 'center', gap: 1 }),
  sheetTitle: css.class({ margin: 0, fontSize: 'lg', fontWeight: 'semibold' }),
  facts: css.class({
    display: 'grid',
    gridTemplateColumns: 'max-content minmax(0, 1fr)',
    columnGap: 2,
    rowGap: 0.5,
    margin: 0,
    fontSize: 'sm',
    '& dt': { color: 'fg-muted' },
    '& dd': { margin: 0, overflowWrap: 'anywhere' },
  }),
  mono: css.class({ fontFamily: 'mono', fontSize: 'xs' }),
  section: css.class({ display: 'flex', flexDirection: 'column', gap: 1, margin: 0 }),
  sectionTitle: css.class({ margin: 0, fontSize: 'md', fontWeight: 'semibold' }),
  steps: css.class({ display: 'flex', flexDirection: 'column', gap: 0.75, margin: 0, padding: 0, listStyle: 'none', fontSize: 'sm' }),
  form: css.class({ display: 'flex', flexDirection: 'column', gap: 1.25 }),
  formRow: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5 }),
  label: css.class({ fontFamily: 'mono', fontSize: 'sm' }),
  checkboxRow: css.class({ display: 'inline-flex', alignItems: 'center', gap: 1, minHeight: '32px', fontSize: 'md', phone: { minHeight: '44px' } }),
  installPanel: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1,
    padding: 1.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
  }),
  warning: css.class({ margin: 0, color: 'danger-ink', fontSize: 'sm' }),
  back: css.class({ '& svg': { transform: 'rotate(180deg)' } }),
  packText: css.class({ display: 'flex', flex: 1, flexDirection: 'column', gap: 0.25, minWidth: 0 }),
  planList: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 0.75,
    margin: 0,
    padding: 0,
    listStyle: 'none',
    fontSize: 'sm',
    overflowWrap: 'anywhere',
  }),
}

const ActionStyle = Recipes.Button.style({ variant: 'outline', tone: 'neutral', size: 'sm' })
const PrimaryStyle = Recipes.Button.style({ size: 'sm' })
const BackStyle = Recipes.Button.style({ variant: 'icon', tone: 'neutral', size: 'sm' })

const statusWords: Readonly<Record<PluginSummary['status'], string>> = { enabled: 'On', disabled: 'Off', failed: 'Failed', pending: 'Pending' }

/** Hot plugins are files, and the manager cannot turn itself off: their switch is read-only. */
const canToggle = (plugin: PluginSummary) => plugin.kind !== 'hot' && plugin.id !== 'plugin-manager'

const matches = (model: Model, plugin: PluginSummary) => {
  const haystack = `${plugin.id} ${plugin.name} ${plugin.description} ${plugin.kind}`.toLowerCase()
  return model.query
    .toLowerCase()
    .split(/\s+/)
    .filter(word => word !== '')
    .every(word => haystack.includes(word))
}

const switchView = (model: Model, plugin: PluginSummary, h: HtmlBuilder<Message>) =>
  h.input([
    h.Type('checkbox'),
    h.Role('switch'),
    h.Id(`plugin-toggle-${plugin.id}`),
    h.AriaLabel(`${plugin.status === 'disabled' ? 'Enable' : 'Disable'} ${plugin.name}`),
    h.Class(styles.switch),
    h.Checked(plugin.status !== 'disabled'),
    h.Disabled(model.busy || !canToggle(plugin)),
    h.OnClick(Message.Toggled({ id: plugin.id, enabled: plugin.status === 'disabled' })),
  ])

const rowView = (model: Model, plugin: PluginSummary, h: HtmlBuilder<Message>) =>
  h.keyed('li')(
    plugin.id,
    [h.Class(styles.row), h.DataAttribute('plugin', plugin.id), h.DataAttribute('status', plugin.status)],
    [
      h.button(
        [h.Type('button'), h.Class(styles.open), h.AriaLabel(`${plugin.name} details`), h.OnClick(Message.Opened({ id: plugin.id }))],
        [
          h.span([h.Class(dots[plugin.status]), h.Title(statusWords[plugin.status])], []),
          h.span(
            [h.Class(styles.text)],
            [
              h.span([h.Class(styles.name)], [plugin.name]),
              h.span(
                [h.Class(classes(styles.meta, truncate))],
                [
                  [
                    plugin.kind,
                    plugin.version ?? '',
                    plugin.missing.length > 0 ? `needs ${plugin.missing.map(each => each.id).join(', ')}` : '',
                    plugin.onboarding > 0 ? 'setup pending' : '',
                    plugin.description,
                  ]
                    .filter(part => part !== '')
                    .join(' · '),
                ],
              ),
            ],
          ),
        ],
      ),
      switchView(model, plugin, h),
    ],
  )

const installView = (model: Model, h: HtmlBuilder<Message>): Html =>
  model.installOpen
    ? h.div(
        [h.Id('plugin-install'), h.Class(styles.installPanel), h.Role('group'), h.AriaLabel('Install a plugin')],
        [
          h.input([
            h.Type('text'),
            h.Id('plugin-install-source'),
            h.AriaLabel('Plugin source'),
            h.Placeholder('Directory, git URL (#ref) or npm:package'),
            h.Class(styles.field),
            h.Value(model.installSource),
            h.OnInput(value => Message.SourceTyped({ value })),
          ]),
          h.input([
            h.Type('text'),
            h.Id('plugin-install-path'),
            h.AriaLabel('Subdirectory'),
            h.Placeholder('Subdirectory (optional)'),
            h.Class(styles.field),
            h.Value(model.installPath),
            h.OnInput(value => Message.PathTyped({ value })),
          ]),
          ...(model.installGrant.length === 0
            ? []
            : [
                h.div(
                  [h.Id('plugin-install-permissions'), h.Class(styles.formRow)],
                  [
                    h.p([h.Class(styles.sectionTitle)], ['It asks for']),
                    h.ul(
                      [h.Class(styles.steps)],
                      model.installGrant.map(token => h.li([h.Class(styles.label), h.DataAttribute('permission', token)], [token])),
                    ),
                  ],
                ),
              ]),
          h.div(
            [h.Class(styles.toolbar)],
            [
              Button.view(
                model.installGrant.length === 0
                  ? {
                      label: model.busy ? 'Installing…' : 'Install',
                      style: PrimaryStyle,
                      disabled: model.busy || model.installSource.trim() === '',
                      onClick: Message.Install(),
                      attributes: { button: [h.Id('plugin-install-submit')] },
                    }
                  : {
                      label: model.busy ? 'Installing…' : 'Grant and install',
                      style: PrimaryStyle,
                      disabled: model.busy,
                      onClick: Message.GrantInstall(),
                      attributes: { button: [h.Id('plugin-install-grant')] },
                    },
                h,
              ),
              Button.view({ label: 'Cancel', style: ActionStyle, onClick: Message.ClosedInstall() }, h),
            ],
          ),
        ],
      )
    : h.div([h.Id('plugin-install'), h.Hidden(true)], [])

const planMarks: Readonly<Record<PackPlan['items'][number]['action'], string>> = { add: '+', change: '~', unchanged: '=', remove: '−', skip: '!' }

/** `3 plugins · 1 agent · 2 skills`: what a pack holds, by kind. */
const contentsLine = (pack: PackSummary) =>
  (
    [
      [pack.contents.plugins.length, 'plugin'],
      [pack.contents.agents.length, 'agent'],
      [pack.contents.skills.length, 'skill'],
      [pack.contents.triggers.length, 'trigger'],
      [pack.contents.mcpServers.length, 'MCP server'],
      [pack.contents.prompts.length, 'prompt'],
    ] as const
  )
    .filter(([count]) => count > 0)
    .map(([count, word]) => `${count} ${word}${count === 1 ? '' : 's'}`)
    .join(' · ')

const planView = (model: Model, plan: PackPlan, h: HtmlBuilder<Message>): Html =>
  h.div(
    [h.Id('pack-plan'), h.Class(styles.installPanel), h.Role('group'), h.AriaLabel(`Preview of pack ${plan.pack}`), h.DataAttribute('pack', plan.pack)],
    [
      h.p(
        [h.Class(styles.sectionTitle)],
        [
          `${plan.installed ? 'Update' : 'Install'} ${plan.origin === 'claude-code' ? 'Claude Code plugin' : 'pack'} ${plan.pack}${plan.version === null ? '' : `@${plan.version}`}`,
        ],
      ),
      h.ul(
        [h.Class(styles.planList)],
        plan.items.map(item =>
          h.li(
            [h.DataAttribute('item', `${item.kind}:${item.id}`), h.DataAttribute('action', item.action)],
            [
              h.span(
                [h.Class(item.action === 'skip' ? styles.warning : item.action === 'unchanged' ? stepMarks.unavailable : stepMarks.done)],
                [`${planMarks[item.action]} `],
              ),
              item.detail,
              ...(item.reason === null ? [] : [h.span([h.Class(styles.meta)], [` — ${item.reason}`])]),
            ],
          ),
        ),
      ),
      ...(plan.unmapped.length === 0
        ? []
        : [
            h.p([h.Class(styles.sectionTitle)], [`Not mapped (${plan.unmapped.length})`]),
            h.ul(
              [h.Id('pack-unmapped'), h.Class(styles.planList)],
              plan.unmapped.map(each =>
                h.li(
                  [h.DataAttribute('part', each.part)],
                  [h.span([h.Class(styles.mono)], [each.part]), h.span([h.Class(styles.meta)], [` — ${each.reason}`])],
                ),
              ),
            ),
          ]),
      ...plan.warnings.map(warning => h.p([h.Class(styles.warning)], [warning])),
      h.div(
        [h.Class(styles.toolbar)],
        [
          Button.view(
            {
              label: model.busy ? 'Applying…' : plan.installed ? 'Update' : 'Install',
              style: PrimaryStyle,
              disabled: model.busy || plan.items.every(item => item.action === 'unchanged' || item.action === 'skip'),
              onClick: Message.ApplyPack(),
              attributes: { button: [h.Id('pack-apply')] },
            },
            h,
          ),
          Button.view({ label: 'Cancel', style: ActionStyle, onClick: Message.ClosedPlan(), attributes: { button: [h.Id('pack-plan-cancel')] } }, h),
        ],
      ),
    ],
  )

const packActions = (model: Model, pack: PackSummary, h: HtmlBuilder<Message>): Html =>
  model.confirming === `pack-remove:${pack.name}`
    ? h.div(
        [h.Class(styles.toolbar)],
        [
          Button.view(
            {
              label: 'Remove',
              style: PrimaryStyle,
              disabled: model.busy,
              onClick: Message.RemovePack({ name: pack.name }),
              attributes: { button: [h.Id(`pack-remove-confirm-${pack.name}`)] },
            },
            h,
          ),
          Button.view({ label: 'Cancel', style: ActionStyle, onClick: Message.CancelledConfirm() }, h),
        ],
      )
    : h.div(
        [h.Class(styles.toolbar)],
        pack.installed === null
          ? [
              Button.view(
                {
                  label: pack.applied ? 'Applied' : 'Preview',
                  style: ActionStyle,
                  disabled: model.busy || pack.applied,
                  onClick: Message.PreviewPack({ name: pack.name, source: '', update: false }),
                  attributes: { button: [h.Id(`pack-preview-${pack.name}`), h.AriaLabel(`Preview pack ${pack.name}`)] },
                },
                h,
              ),
            ]
          : [
              Button.view(
                {
                  label: 'Update',
                  style: ActionStyle,
                  disabled: model.busy,
                  onClick: Message.PreviewPack({ name: pack.name, source: '', update: true }),
                  attributes: { button: [h.Id(`pack-update-${pack.name}`), h.AriaLabel(`Check pack ${pack.name} for updates`)] },
                },
                h,
              ),
              Button.view(
                {
                  label: 'Remove',
                  style: ActionStyle,
                  disabled: model.busy,
                  onClick: Message.AskedConfirm({ what: `pack-remove:${pack.name}` }),
                  attributes: { button: [h.Id(`pack-remove-${pack.name}`), h.AriaLabel(`Remove pack ${pack.name}`)] },
                },
                h,
              ),
            ],
      )

const packsView = (model: Model, h: HtmlBuilder<Message>): Html =>
  h.section(
    [h.Id('plugin-packs'), h.Class(styles.section)],
    [
      h.h3([h.Class(styles.sectionTitle)], ['Packs']),
      h.div(
        [h.Class(styles.toolbar)],
        [
          h.input([
            h.Type('text'),
            h.Id('pack-source'),
            h.AriaLabel('Pack source'),
            h.Placeholder('Pack folder, Claude Code plugin or git URL'),
            h.Class(styles.search),
            h.Value(model.packSource),
            h.OnInput(value => Message.PackSourceTyped({ value })),
          ]),
          Button.view(
            {
              label: 'Preview',
              style: ActionStyle,
              disabled: model.busy || model.packSource.trim() === '',
              onClick: Message.PreviewPack({ name: '', source: model.packSource.trim(), update: false }),
              attributes: { button: [h.Id('pack-source-preview')] },
            },
            h,
          ),
        ],
      ),
      ...(model.packPlan === null ? [] : [planView(model, model.packPlan, h)]),
      h.ul(
        [h.Class(styles.list)],
        model.packs.map(pack =>
          h.keyed('li')(
            pack.name,
            [h.Class(styles.row), h.DataAttribute('pack', pack.name), h.DataAttribute('installed', String(pack.installed !== null))],
            [
              h.span(
                [h.Class(styles.packText)],
                [
                  h.span([h.Class(styles.name)], [pack.name, pack.version === null ? '' : `@${pack.version}`, pack.applied ? ' ✓' : '']),
                  h.span(
                    [h.Class(classes(styles.meta, truncate))],
                    [[contentsLine(pack), pack.origin, pack.description].filter(part => part !== '').join(' · ')],
                  ),
                ],
              ),
              packActions(model, pack, h),
            ],
          ),
        ),
      ),
      ...(model.confirming.startsWith('pack-remove:')
        ? [h.p([h.Class(settingsNote)], ['Removing a pack takes out what it added and puts back what it changed.'])]
        : []),
    ],
  )

const listView = (model: Model, h: HtmlBuilder<Message>): ReadonlyArray<Html> => {
  const visible = model.plugins.filter(plugin => matches(model, plugin))
  return [
    h.div(
      [h.Class(styles.toolbar)],
      [
        h.input([
          h.Type('search'),
          h.Id('plugin-search'),
          h.AriaLabel('Search plugins'),
          h.Placeholder('Search plugins'),
          h.Class(styles.search),
          h.Value(model.query),
          h.OnInput(value => Message.Typed({ value })),
        ]),
        Button.view(
          {
            label: 'Install',
            icon: icon('plus', h),
            style: ActionStyle,
            onClick: Message.OpenedInstall(),
            attributes: { button: [h.Id('plugin-install-open')] },
          },
          h,
        ),
      ],
    ),
    installView(model, h),
    h.p(
      [h.Id('plugin-count'), h.Class(settingsNote), h.AriaLive('polite')],
      [
        `${model.plugins.filter(plugin => plugin.status === 'enabled').length} of ${model.plugins.length} enabled${visible.length === model.plugins.length ? '' : ` · ${visible.length} shown`}`,
      ],
    ),
    visible.length === 0 && model.plugins.length > 0
      ? h.p([h.Id('plugin-empty'), h.Class(settingsNote)], ['No plugin matches.'])
      : h.ul(
          [h.Id('plugin-list'), h.Class(styles.list)],
          visible.map(plugin => rowView(model, plugin, h)),
        ),
    packsView(model, h),
  ]
}

const controlView = (model: Model, detail: PluginDetail, field: ConfigField, h: HtmlBuilder<Message>): Html => {
  const id = `plugin-config-${field.key}`
  const current = isRecord(detail.config) ? detail.config[field.key] : undefined
  const text = model.drafts[field.key] ?? fieldText(field, current)
  if (field.kind === 'boolean')
    return h.label(
      [h.Class(styles.checkboxRow), h.For(id)],
      [
        h.input([
          h.Type('checkbox'),
          h.Id(id),
          h.Class(styles.switch),
          h.Checked(text === 'true'),
          h.OnClick(Message.Drafted({ key: field.key, value: text === 'true' ? 'false' : 'true' })),
        ]),
        field.key,
      ],
    )
  if (field.kind === 'enum')
    return h.select(
      [h.Id(id), h.Class(styles.field), h.OnChange(value => Message.Drafted({ key: field.key, value }))],
      [
        h.option([h.Value(''), h.Selected(text === '')], ['(default)']),
        ...field.options.map(option => h.option([h.Value(option), h.Selected(option === text)], [option])),
      ],
    )
  if (field.kind === 'json')
    return h.textarea([
      h.Id(id),
      h.Class(styles.json),
      h.Rows(3),
      h.Value(text),
      h.Placeholder('JSON'),
      h.OnInput(value => Message.Drafted({ key: field.key, value })),
    ])
  return h.input([
    h.Type(field.kind === 'number' ? 'number' : 'text'),
    h.Id(id),
    h.Class(styles.field),
    h.Value(text),
    h.Placeholder(field.required ? 'required' : 'default'),
    h.OnInput(value => Message.Drafted({ key: field.key, value })),
  ])
}

const configView = (model: Model, detail: PluginDetail, h: HtmlBuilder<Message>): ReadonlyArray<Html> => {
  const fields = configFields(detail.configSchema)
  if (fields.length === 0) return []
  return [
    h.section(
      [h.Id('plugin-config'), h.Class(styles.section)],
      [
        h.h3([h.Class(styles.sectionTitle)], ['Configuration']),
        h.div(
          [h.Class(styles.form)],
          fields.map(field =>
            h.div(
              [h.Class(styles.formRow), h.DataAttribute('field', field.key)],
              [
                ...(field.kind === 'boolean' ? [] : [h.label([h.Class(styles.label), h.For(`plugin-config-${field.key}`)], [field.key])]),
                controlView(model, detail, field, h),
                ...(field.description === '' ? [] : [h.span([h.Class(styles.meta)], [field.description])]),
                ...(model.fieldErrors[field.key] === undefined ? [] : [h.span([h.Class(inlineError), h.Role('alert')], [model.fieldErrors[field.key] ?? ''])]),
              ],
            ),
          ),
        ),
        h.div(
          [h.Class(styles.toolbar)],
          [
            Button.view(
              {
                label: 'Save',
                style: PrimaryStyle,
                disabled: model.busy,
                onClick: Message.SavedConfig(),
                attributes: { button: [h.Id('plugin-config-save')] },
              },
              h,
            ),
            Button.view(
              {
                label: 'Reset to defaults',
                style: ActionStyle,
                disabled: model.busy || detail.config === null,
                onClick: Message.ResetConfig(),
                attributes: { button: [h.Id('plugin-config-reset')] },
              },
              h,
            ),
          ],
        ),
      ],
    ),
  ]
}

const sheetView = (model: Model, h: HtmlBuilder<Message>): ReadonlyArray<Html> => {
  const detail = model.detail
  const back = Button.view(
    {
      label: 'Back to plugins',
      icon: icon('chevron', h),
      style: BackStyle,
      onClick: Message.Closed(),
      attributes: { button: [h.Id('plugin-back'), h.Class(styles.back)] },
    },
    h,
  )
  if (detail === null) return [h.div([h.Class(styles.sheetHead)], [back, h.span([h.Class(settingsNote)], ['Loading…'])])]
  const facts: ReadonlyArray<readonly [string, string]> = [
    ['Status', statusWords[detail.status]],
    ['Kind', detail.kind],
    ['Version', detail.version ?? '—'],
    ['Source', detail.source],
    ...(detail.lock === null ? [] : [['Integrity', detail.lock.integrity.slice(0, 23)] as const]),
    ...(detail.exposes.length === 0 ? [] : [['Exposes', detail.exposes.join(', ')] as const]),
    ...(detail.permissions.length === 0 ? [] : [['Uses', detail.permissions.join(', ')] as const]),
    ...(detail.requires.length === 0 ? [] : [['Requires', detail.requires.join(', ')] as const]),
  ]
  return [
    h.div(
      [h.Id('plugin-sheet'), h.Class(styles.sheet), h.DataAttribute('plugin', detail.id)],
      [
        h.div(
          [h.Class(styles.sheetHead)],
          [
            back,
            h.span([h.Class(dots[detail.status])], []),
            h.h3([h.Id('plugin-sheet-title'), h.Class(styles.sheetTitle)], [detail.name]),
            h.span([h.Class(styles.toolbar)], [switchView(model, detail, h)]),
          ],
        ),
        ...(detail.description === '' ? [] : [h.p([h.Class(settingsNote)], [detail.description])]),
        h.dl(
          [h.Class(styles.facts)],
          facts.flatMap(([term, value]) => [h.dt([], [term]), h.dd([h.Class(term === 'Exposes' || term === 'Integrity' ? styles.mono : '')], [value])]),
        ),
        ...detail.missing.map(requirement => h.p([h.Class(styles.warning), h.Role('alert')], [`Needs ${requirement.id}: ${requirement.fix}`])),
        ...detail.diagnostics.map(line => h.p([h.Class(styles.warning)], [line])),
        ...(detail.steps.length === 0
          ? []
          : [
              h.section(
                [h.Id('plugin-steps'), h.Class(styles.section)],
                [
                  h.h3([h.Class(styles.sectionTitle)], ['Setup']),
                  h.ul(
                    [h.Class(styles.steps)],
                    detail.steps.map(step =>
                      h.li(
                        [h.DataAttribute('step', step.id), h.DataAttribute('status', step.status)],
                        [
                          h.span([h.Class(stepMarks[step.status])], [step.status === 'done' ? '✓ ' : '○ ']),
                          step.title,
                          step.status === 'done' ? '' : ` — ${step.hint}`,
                        ],
                      ),
                    ),
                  ),
                ],
              ),
            ]),
        ...configView(model, detail, h),
        ...(detail.kind === 'installed'
          ? [
              h.div(
                [h.Class(styles.toolbar)],
                model.confirming === 'remove'
                  ? [
                      h.span([h.Class(styles.warning)], [`Remove ${detail.name}? Its files, lock entry and settings are deleted.`]),
                      Button.view(
                        {
                          label: 'Remove',
                          style: PrimaryStyle,
                          disabled: model.busy,
                          onClick: Message.Remove(),
                          attributes: { button: [h.Id('plugin-remove-confirm')] },
                        },
                        h,
                      ),
                      Button.view({ label: 'Cancel', style: ActionStyle, onClick: Message.CancelledConfirm() }, h),
                    ]
                  : [
                      Button.view(
                        {
                          label: 'Remove plugin',
                          style: ActionStyle,
                          disabled: model.busy,
                          onClick: Message.AskedConfirm({ what: 'remove' }),
                          attributes: { button: [h.Id('plugin-remove')] },
                        },
                        h,
                      ),
                    ],
              ),
            ]
          : []),
      ],
    ),
  ]
}

const view = defineView<Model, Message>((model, h) =>
  h.section(
    [h.Id('plugin-manager'), h.Class(settingsPanel), h.AriaBusy(model.busy)],
    [
      ...(model.selected === '' ? listView(model, h) : sheetView(model, h)),
      model.notice === ''
        ? h.p([h.Id('plugin-notice'), h.Hidden(true)], [])
        : h.p([h.Id('plugin-notice'), h.Class(classes(settingsNote, styles.mono)), h.Role('status')], [model.notice]),
      model.error === '' ? h.p([h.Id('plugin-error'), h.Hidden(true)], []) : h.p([h.Id('plugin-error'), h.Class(inlineError), h.Role('alert')], [model.error]),
    ],
  ),
)

/**
 * Settings > Plugins: every plugin with its switch, a search, an info sheet with the config form its Schema generates,
 * install from a directory, git URL or npm package, and packs. Every change is a plugin-manager operation and the page
 * says what it wrote and which plugins the new generation loaded.
 */
export const PluginManager = Bundle.make('PluginManager', {
  Model,
  Message,
  init: () => ({
    model: {
      plugins: [],
      packs: [],
      query: '',
      selected: '',
      detail: null,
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
    commands: [LoadAll()],
  }),
  update,
  subscriptions,
  view,
})

export type PluginManagerModel = Model

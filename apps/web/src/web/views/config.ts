import {
  configChanges,
  configExport,
  configGet,
  configImport,
  configSchema,
  configSet,
  configUnset,
  EffectiveSetting,
  ImportResult,
  PluginSettings,
  type SettingInfo,
} from '@maocode/config/contracts'
import { Effect, Option, Schema, Stream } from 'effect'
import { Command, Subscription, type Update } from 'foldkit'
import type { Html, HtmlBuilder } from 'foldkit/html'
import { defineMessageUnion } from 'foldkit/message'
import { defineView } from 'foldkit/submodel'
import { Bundle } from 'foldkit-bundle'
import { Button, Recipes } from 'foldkit-mixins-ui'
import { inlineError, settingsNote, settingsPanel } from '../design/common.ts'
import { css } from '../design/css.ts'
import { describeError } from '../errors.ts'
import { KernelClient } from '../kernel-client.ts'

const Model = Schema.Struct({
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
type Model = typeof Model.Type

const Message = defineMessageUnion({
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
type Message = typeof Message.Type

const Load = Command.define('LoadConfig', {
  messages: [Message.Loaded, Message.Failed],
  execute: KernelClient.use(client => Effect.all([client.invoke(configSchema, {}), client.invoke(configGet, {})], { concurrency: 'unbounded' })).pipe(
    Effect.map(([schema, values]) => Message.Loaded({ plugins: schema.plugins, settings: values.settings })),
    Effect.catch(error => Effect.succeed(Message.Failed({ message: describeError(error) }))),
  ),
})

const savedNotice = (result: { readonly key: string; readonly restartRequired: boolean; readonly note: string | null }) =>
  [`Saved ${result.key}.`, result.restartRequired ? 'Applies after a restart.' : '', result.note ?? ''].filter(part => part !== '').join(' ')

const SetValue = Command.define('SetConfigValue', {
  args: { key: Schema.String, value: Schema.Json },
  messages: [Message.Saved, Message.Refused],
  execute: ({ key, value }: { readonly key: string; readonly value: Schema.Json }) =>
    KernelClient.use(client => client.invoke(configSet, { key, value })).pipe(
      Effect.map(result => Message.Saved({ key, notice: savedNotice(result) })),
      Effect.catch(error => Effect.succeed(Message.Refused({ key, message: describeError(error) }))),
    ),
})

const UnsetValue = Command.define('UnsetConfigValue', {
  args: { key: Schema.String },
  messages: [Message.Saved, Message.Refused],
  execute: ({ key }: { readonly key: string }) =>
    KernelClient.use(client => client.invoke(configUnset, { key })).pipe(
      Effect.map(result => Message.Saved({ key, notice: `Reset ${key}.${result.restartRequired ? ' Applies after a restart.' : ''}` })),
      Effect.catch(error => Effect.succeed(Message.Refused({ key, message: describeError(error) }))),
    ),
})

const ExportAll = Command.define('ExportConfig', {
  messages: [Message.Exported, Message.Failed],
  execute: KernelClient.use(client => client.invoke(configExport, {})).pipe(
    Effect.map(result => Message.Exported({ text: result.share ?? JSON.stringify(result.document, null, 2) })),
    Effect.catch(error => Effect.succeed(Message.Failed({ message: describeError(error) }))),
  ),
})

const importPayload = (text: string): Option.Option<{ readonly share: string } | { readonly document: Schema.Json }> => {
  const trimmed = text.trim()
  if (trimmed.startsWith('mao1.')) return Option.some({ share: trimmed })
  return Option.map(Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json))(trimmed), document => ({ document }))
}

const RunImport = Command.define('ImportConfig', {
  args: { text: Schema.String, apply: Schema.Boolean },
  messages: [Message.Previewed, Message.Failed],
  execute: ({ text, apply }: { readonly text: string; readonly apply: boolean }) =>
    Option.match(importPayload(text), {
      onNone: () => Effect.succeed(Message.Failed({ message: 'Paste the JSON or the mao1. string that an export produced.' })),
      onSome: payload =>
        KernelClient.use(client => client.invoke(configImport, { ...payload, ...(apply ? { apply: true, confirm: true } : {}) })).pipe(
          Effect.map(result => Message.Previewed({ result })),
          Effect.catch(error => Effect.succeed(Message.Failed({ message: describeError(error) }))),
        ),
    }),
})

const infoOf = (model: Model, key: string): SettingInfo | undefined => model.plugins.flatMap(plugin => plugin.settings).find(info => info.key === key)

/** A field's text as the JSON value its Schema takes: numbers and booleans by type, JSON for anything structured. */
const valueFromText = (info: SettingInfo, text: string): Option.Option<Schema.Json> => {
  const type = info.jsonSchema['type']
  if (type === 'integer' || type === 'number') {
    const parsed = Number(text)
    return text.trim() === '' || Number.isNaN(parsed) ? Option.none() : Option.some(parsed)
  }
  if (type === 'boolean') return Option.some(text === 'true')
  if (type === 'string' || Array.isArray(info.jsonSchema['enum'])) return Option.some(text)
  return Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json))(text)
}

const withoutKey = (record: { readonly [key: string]: string }, key: string) => Object.fromEntries(Object.entries(record).filter(([name]) => name !== key))

const update = (model: Model, message: Message) =>
  Message.match<Update.Return<Model, Message, KernelClient>>(message, {
    Loaded: ({ plugins, settings }) => ({ model: { ...model, plugins, settings, error: '' } }),
    Typed: ({ value }) => ({ model: { ...model, query: value } }),
    ToggledModified: () => ({ model: { ...model, modifiedOnly: !model.modifiedOnly } }),
    Drafted: ({ key, value }) => ({ model: { ...model, drafts: { ...model.drafts, [key]: value } } }),
    Committed: ({ key, value }) => {
      const info = infoOf(model, key)
      if (info === undefined) return { model }
      return Option.match(valueFromText(info, value), {
        onNone: () => ({ model: { ...model, errors: { ...model.errors, [key]: 'Not a valid value for this setting.' } } }),
        onSome: parsed => ({ model: { ...model, errors: withoutKey(model.errors, key) }, commands: [SetValue({ key, value: parsed })] }),
      })
    },
    Reset: ({ key }) => ({ model, commands: [UnsetValue({ key })] }),
    Saved: ({ key, notice }) => ({
      model: { ...model, notice, drafts: withoutKey(model.drafts, key), errors: withoutKey(model.errors, key) },
      commands: [Load()],
    }),
    Refused: ({ key, message: reason }) => ({ model: { ...model, errors: { ...model.errors, [key]: reason } } }),
    Export: () => ({ model, commands: [ExportAll()] }),
    Exported: ({ text }) => ({ model: { ...model, exported: text, error: '' } }),
    ImportTyped: ({ value }) => ({ model: { ...model, importText: value, preview: null } }),
    Preview: () => ({ model, commands: [RunImport({ text: model.importText, apply: false })] }),
    Previewed: ({ result }) => ({ model: { ...model, preview: result, error: '' }, commands: result.applied ? [Load()] : [] }),
    Apply: () => ({ model, commands: [RunImport({ text: model.importText, apply: true })] }),
    Changed: () => ({ model, commands: [Load()] }),
    Failed: ({ message: error }) => ({ model: { ...model, error } }),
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

const styles = {
  toolbar: css.class({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1.5 }),
  search: css.class(fieldBase, { flex: 1, width: 'auto', minWidth: '160px' }),
  toggle: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 1,
    minHeight: '32px',
    fontSize: 'md',
    cursor: 'pointer',
    phone: { minHeight: '44px' },
  }),
  group: css.class({ display: 'flex', flexDirection: 'column', gap: 1, margin: 0 }),
  groupTitle: css.class({ margin: 0, fontSize: 'md', fontWeight: 'semibold' }),
  list: css.class({ margin: 0, padding: 0, borderWidth: '1px', borderStyle: 'solid', borderColor: 'border', borderRadius: 'lg', listStyle: 'none' }),
  row: css.class({
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 220px)',
    alignItems: 'start',
    columnGap: 2,
    rowGap: 0.5,
    paddingBlock: 1.25,
    paddingInline: 1.75,
    borderLeftWidth: '2px',
    borderLeftStyle: 'solid',
    borderLeftColor: 'transparent',
    '& + &': { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' },
    '&[data-modified="true"]': { borderLeftColor: 'accent' },
    phone: { gridTemplateColumns: 'minmax(0, 1fr)' },
  }),
  text: css.class({ display: 'flex', flexDirection: 'column', gap: 0.25, minWidth: 0, fontSize: 'md' }),
  key: css.class({ fontFamily: 'mono', fontSize: 'sm', overflowWrap: 'anywhere' }),
  source: css.class({ color: 'fg-muted', fontSize: 'xs' }),
  control: css.class({ display: 'flex', alignItems: 'center', gap: 1 }),
  field: css.class(fieldBase),
  json: css.class(fieldBase, { minHeight: '64px', maxHeight: '160px', overflowY: 'auto', fontFamily: 'mono', fontSize: 'sm', overflowWrap: 'anywhere' }),
  checkbox: css.class({ width: '18px', height: '18px', margin: 0, accentColor: 'accent' }),
  portable: css.class({ display: 'flex', flexDirection: 'column', gap: 1 }),
  changes: css.class({ margin: 0, paddingLeft: 3, fontFamily: 'mono', fontSize: 'xs' }),
}

const ActionStyle = Recipes.Button.style({ variant: 'outline', tone: 'neutral', size: 'sm' })

const show = (value: Schema.Json) => (typeof value === 'string' ? value : JSON.stringify(value))

const sourceText = (setting: EffectiveSetting) =>
  setting.modified
    ? `Modified · ${setting.source}${setting.hasDefault ? ` · default ${show(setting.default)}` : ''}`
    : setting.hasDefault
      ? 'Default'
      : 'Default (computed by the plugin)'

const matches = (model: Model, setting: EffectiveSetting) => {
  if (model.modifiedOnly && !setting.modified) return false
  const haystack = `${setting.key} ${setting.plugin} ${setting.description}`.toLowerCase()
  return model.query
    .toLowerCase()
    .split(/\s+/)
    .filter(word => word !== '')
    .every(word => haystack.includes(word))
}

const fieldId = (key: string) => `setting-${key.replace(/[^A-Za-z0-9_-]/g, '-')}`

const controlView = (model: Model, info: SettingInfo, setting: EffectiveSetting, h: HtmlBuilder<Message>): Html => {
  const id = fieldId(info.key)
  const label = h.AriaLabel(info.key)
  const enumValues = info.jsonSchema['enum']
  if (info.jsonSchema['type'] === 'boolean')
    return h.input([
      h.Type('checkbox'),
      h.Id(id),
      label,
      h.Class(styles.checkbox),
      h.Checked(setting.value === true),
      h.OnClick(Message.Committed({ key: info.key, value: setting.value === true ? 'false' : 'true' })),
    ])
  if (Array.isArray(enumValues))
    return h.select(
      [h.Id(id), label, h.Class(styles.field), h.OnChange(value => Message.Committed({ key: info.key, value }))],
      enumValues.map(option => h.option([h.Value(show(option)), h.Selected(show(option) === show(setting.value))], [show(option)])),
    )
  const draft = model.drafts[info.key]
  const type = info.jsonSchema['type']
  if (type === 'integer' || type === 'number' || type === 'string')
    return h.input([
      h.Type(type === 'string' ? 'text' : 'number'),
      h.Id(id),
      label,
      h.Class(styles.field),
      h.Value(draft ?? (setting.value === null ? '' : show(setting.value))),
      h.OnInput(value => Message.Drafted({ key: info.key, value })),
      h.OnChange(value => Message.Committed({ key: info.key, value })),
    ])
  return h.textarea([
    h.Id(id),
    label,
    h.Class(styles.json),
    h.Rows(3),
    h.Value(draft ?? (setting.value === null ? '' : JSON.stringify(setting.value, null, 2))),
    h.OnInput(value => Message.Drafted({ key: info.key, value })),
    h.OnChange(value => Message.Committed({ key: info.key, value })),
  ])
}

const rowView = (model: Model, info: SettingInfo, setting: EffectiveSetting, h: HtmlBuilder<Message>) =>
  h.keyed('li')(
    info.key,
    [h.Class(styles.row), h.DataAttribute('modified', setting.modified ? 'true' : 'false'), h.DataAttribute('key', info.key)],
    [
      h.div(
        [h.Class(styles.text)],
        [
          h.label([h.Class(styles.key), h.For(fieldId(info.key))], [info.key]),
          h.span([], [info.description]),
          h.span([h.Class(styles.source)], [sourceText(setting), info.apply === 'restart' ? ' · restart' : ' · live']),
          ...(setting.note === null ? [] : [h.span([h.Class(styles.source)], [setting.note])]),
          ...(model.errors[info.key] === undefined ? [] : [h.span([h.Class(inlineError), h.Role('alert')], [model.errors[info.key] ?? ''])]),
        ],
      ),
      h.div(
        [h.Class(styles.control)],
        [
          controlView(model, info, setting, h),
          ...(setting.modified && setting.source !== 'env'
            ? [
                Button.view(
                  {
                    label: 'Reset',
                    style: ActionStyle,
                    onClick: Message.Reset({ key: info.key }),
                    attributes: { button: [h.Id(`reset-${fieldId(info.key)}`), h.AriaLabel(`Reset ${info.key} to default`)] },
                  },
                  h,
                ),
              ]
            : []),
        ],
      ),
    ],
  )

const portableView = (model: Model, h: HtmlBuilder<Message>) =>
  h.div(
    [h.Class(styles.portable)],
    [
      h.div(
        [h.Class(styles.toolbar)],
        [
          Button.view({ label: 'Export', style: ActionStyle, onClick: Message.Export(), attributes: { button: [h.Id('config-export')] } }, h),
          ...(model.exported === ''
            ? []
            : [
                h.a(
                  [
                    h.Id('config-download'),
                    h.Href(`data:application/json;charset=utf-8,${encodeURIComponent(model.exported)}`),
                    h.Download('maocode-config.json'),
                  ],
                  ['Download'],
                ),
              ]),
        ],
      ),
      ...(model.exported === ''
        ? []
        : [h.textarea([h.Id('config-exported'), h.AriaLabel('Exported configuration'), h.Class(styles.json), h.Rows(3), h.Value(model.exported)])]),
      h.textarea([
        h.Id('config-import'),
        h.AriaLabel('Configuration to import'),
        h.Placeholder('Paste an export (JSON or mao1. string)'),
        h.Class(styles.json),
        h.Rows(3),
        h.Value(model.importText),
        h.OnInput(value => Message.ImportTyped({ value })),
      ]),
      h.div(
        [h.Class(styles.toolbar)],
        [
          Button.view(
            {
              label: 'Preview import',
              style: ActionStyle,
              disabled: model.importText.trim() === '',
              onClick: Message.Preview(),
              attributes: { button: [h.Id('config-preview')] },
            },
            h,
          ),
          Button.view(
            {
              label: 'Apply import',
              style: ActionStyle,
              disabled: model.preview === null || model.preview.applied || model.preview.changes.every(change => change.action === 'unchanged'),
              onClick: Message.Apply(),
              attributes: { button: [h.Id('config-apply')] },
            },
            h,
          ),
        ],
      ),
      ...(model.preview === null
        ? []
        : [
            h.ul(
              [h.Id('config-preview-changes'), h.Class(styles.changes)],
              [
                ...model.preview.changes.map(change =>
                  h.li([], [`${change.action} ${change.key} = ${change.to === null ? '—' : show(change.to)} [${change.scope}]`]),
                ),
                ...model.preview.unknownPlugins.map(plugin => h.li([], [plugin.hint])),
                ...model.preview.missingSecrets.map(alias => h.li([], [`missing secret MAOCODE_SECRET_${alias}`])),
              ],
            ),
            h.p([h.Id('config-import-hint'), h.Class(settingsNote)], [model.preview.hint]),
          ]),
    ],
  )

const view = defineView<Model, Message>((model, h) => {
  const visible = model.settings.filter(setting => matches(model, setting))
  const byKey = new Map(model.plugins.flatMap(plugin => plugin.settings).map(info => [info.key, info] as const))
  const groups = model.plugins.map(plugin => ({ plugin, rows: visible.filter(setting => setting.plugin === plugin.id) })).filter(group => group.rows.length > 0)
  return h.section(
    [h.Id('config'), h.Class(settingsPanel)],
    [
      h.div(
        [h.Class(styles.toolbar)],
        [
          h.input([
            h.Type('search'),
            h.Id('config-search'),
            h.AriaLabel('Search settings'),
            h.Placeholder('Search settings'),
            h.Class(styles.search),
            h.Value(model.query),
            h.OnInput(value => Message.Typed({ value })),
          ]),
          h.label(
            [h.Class(styles.toggle), h.For('config-modified')],
            [
              h.input([
                h.Type('checkbox'),
                h.Id('config-modified'),
                h.Class(styles.checkbox),
                h.Checked(model.modifiedOnly),
                h.OnClick(Message.ToggledModified()),
              ]),
              'Modified',
            ],
          ),
        ],
      ),
      h.p([h.Id('config-count'), h.Class(settingsNote), h.AriaLive('polite')], [`${visible.length} of ${model.settings.length} settings`]),
      model.notice === '' ? h.p([h.Id('config-notice')], []) : h.p([h.Id('config-notice'), h.Class(settingsNote), h.Role('status')], [model.notice]),
      ...groups.map(group =>
        h.section(
          [h.Class(styles.group), h.DataAttribute('plugin', group.plugin.id)],
          [
            h.h3([h.Class(styles.groupTitle)], [group.plugin.id]),
            h.ul(
              [h.Class(styles.list)],
              group.rows.flatMap(setting => {
                const info = byKey.get(setting.key)
                return info === undefined ? [] : [rowView(model, info, setting, h)]
              }),
            ),
          ],
        ),
      ),
      ...(groups.length === 0 && model.settings.length > 0 ? [h.p([h.Id('config-empty'), h.Class(settingsNote)], ['No setting matches.'])] : []),
      portableView(model, h),
      model.error === '' ? h.p([h.Id('config-error')], []) : h.p([h.Id('config-error'), h.Class(inlineError), h.Role('alert')], [model.error]),
    ],
  )
})

/** Settings > General: every plugin's settings as forms from their Schemas, what differs from the defaults, export and import. */
export const ConfigView = Bundle.make('Config', {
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
  update,
  subscriptions,
  view,
})

export type ConfigModel = Model

import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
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
  SettingInfo,
} from '@maocode/config/contracts'
import { Effect, Option, Schema, Stream } from 'effect'
import { inlineError, settingsNote, settingsPanel } from '../design/common.ts'
import { css } from '../design/css.ts'
import { describeError } from '../errors.ts'
import { KernelClient } from '../kernel-client.ts'
import { buttonClasses } from '../ui/button-classes.ts'
import { PageUrl } from '../url-state.ts'
import { fieldId, shapeControl } from './setting-controls.ts'
import { type Shape, SettingShape } from './setting-shape.ts'

const { applyAt, invalidText, isWide, omitIn, parseText, problemOf, at: shapeAt, of: shapeOf } = SettingShape

/**
 * Settings › General as an Effect UI island (`effect-ui/island.ts`): every plugin's settings as forms from their
 * Schemas, what differs from the defaults, export and import, over `config.schema`, `config.get`, `config.set`,
 * `config.unset`, `config.export` and `config.import`. The shell hands it no props and it tells the page nothing; it reads
 * and writes through the page's connection (`plans/30-effect-ui.md`, phase 1).
 */
export const ConfigMessage = UiSchema.TaggedEnum({
  Loaded: { plugins: Schema.Array(PluginSettings), settings: Schema.Array(EffectiveSetting) },
  Failed: { message: Schema.String },
  Typed: { value: Schema.String },
  ToggledModified: {},
  /** A group's head was pressed: its rows are shown, or hidden again. */
  ToggledGroup: { plugin: Schema.String },
  /** The address bar moved (Back or Forward): this search and this filter are the ones it names now. */
  FilteredByUrl: { query: Schema.String, modifiedOnly: Schema.Boolean },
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
  /** Another client (the CLI over the transport, an agent) wrote a setting: read them all again. */
  Changed: {},
})
export type ConfigMessage = typeof ConfigMessage.Type

const savedNotice = (result: { readonly key: string; readonly restartRequired: boolean; readonly note: string | null }) =>
  [`Saved ${result.key}.`, result.restartRequired ? 'Applies after a restart.' : '', result.note ?? ''].filter(part => part !== '').join(' ')

export class LoadConfig extends Command.Service<LoadConfig>()('config-island/LoadConfig', {
  args: {},
  success: ConfigMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return () =>
        Effect.all([client.invoke(configSchema, {}), client.invoke(configGet, {})], { concurrency: 'unbounded' }).pipe(
          Effect.map(([schema, values]) => ConfigMessage.Loaded({ plugins: schema.plugins, settings: values.settings })),
          Effect.catch(error => Effect.succeed(ConfigMessage.Failed({ message: describeError(error) }))),
        )
    }),
  )
}

export class SetConfigValue extends Command.Service<SetConfigValue>()('config-island/SetConfigValue', {
  args: { key: Schema.String, value: Schema.Json },
  success: ConfigMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ key, value }: { readonly key: string; readonly value: Schema.Json }) =>
        client.invoke(configSet, { key, value }).pipe(
          Effect.map(result => ConfigMessage.Saved({ key, notice: savedNotice(result) })),
          Effect.catch(error => Effect.succeed(ConfigMessage.Refused({ key, message: describeError(error) }))),
        )
    }),
  )
}

class UnsetConfigValue extends Command.Service<UnsetConfigValue>()('config-island/UnsetConfigValue', {
  args: { key: Schema.String },
  success: ConfigMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ key }: { readonly key: string }) =>
        client.invoke(configUnset, { key }).pipe(
          Effect.map(result => ConfigMessage.Saved({ key, notice: `Reset ${key}.${result.restartRequired ? ' Applies after a restart.' : ''}` })),
          Effect.catch(error => Effect.succeed(ConfigMessage.Refused({ key, message: describeError(error) }))),
        )
    }),
  )
}

export class ExportConfig extends Command.Service<ExportConfig>()('config-island/ExportConfig', {
  args: {},
  success: ConfigMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return () =>
        client.invoke(configExport, {}).pipe(
          Effect.map(result => ConfigMessage.Exported({ text: result.share ?? JSON.stringify(result.document, null, 2) })),
          Effect.catch(error => Effect.succeed(ConfigMessage.Failed({ message: describeError(error) }))),
        )
    }),
  )
}

const importPayload = (text: string): Option.Option<{ readonly share: string } | { readonly document: Schema.Json }> => {
  const trimmed = text.trim()
  if (trimmed.startsWith('mao1.')) return Option.some({ share: trimmed })
  return Option.map(Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json))(trimmed), document => ({ document }))
}

export class ImportConfig extends Command.Service<ImportConfig>()('config-island/ImportConfig', {
  args: { text: Schema.String, apply: Schema.Boolean },
  success: ConfigMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ text, apply }: { readonly text: string; readonly apply: boolean }) =>
        Option.match(importPayload(text), {
          onNone: () => Effect.succeed(ConfigMessage.Failed({ message: 'Paste the JSON or the mao1. string that an export produced.' })),
          onSome: payload =>
            client.invoke(configImport, apply ? { ...payload, apply: true, confirm: true } : payload).pipe(
              Effect.map(result => ConfigMessage.Previewed({ result })),
              Effect.catch(error => Effect.succeed(ConfigMessage.Failed({ message: describeError(error) }))),
            ),
        })
    }),
  )
}

const ConfigModel = Schema.Struct({
  plugins: Schema.Array(PluginSettings),
  settings: Schema.Array(EffectiveSetting),
  query: Schema.String,
  modifiedOnly: Schema.Boolean,
  /** The groups a person opened, by plugin id: presentation only, so it stays out of the address bar. */
  expanded: Schema.Array(Schema.String),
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
type ConfigModel = typeof ConfigModel.Type

/** The Commands the panel runs, and the services their layers provide at mount. */
type ConfigService = LoadConfig | SetConfigValue | UnsetConfigValue | ExportConfig | ImportConfig

/** A step the panel takes: the Model it holds, and the one Command it runs when the step writes something. */
interface ConfigStep {
  readonly model: ConfigModel
  readonly command?: Command.Command<ConfigMessage, ConfigService>
}

/** What an update handler changes: the step a decision becomes, with its Command when the decision writes. */
interface ConfigSetter {
  set(model: ConfigModel): Component.Step<ConfigModel, ConfigMessage, never, any, any>
}

const step = (apply: ConfigSetter, next: ConfigStep): Component.Step<ConfigModel, ConfigMessage, never, any, any> =>
  next.command === undefined ? apply.set(next.model) : apply.set(next.model).run(next.command)

const infoOf = (model: ConfigModel, key: string): SettingInfo | undefined => model.plugins.flatMap(plugin => plugin.settings).find(info => info.key === key)

const shapes = new WeakMap<SettingInfo, Shape>()
/** A setting's shape, read once per registry entry. */
const shapeFor = (info: SettingInfo): Shape => {
  const known = shapes.get(info)
  if (known !== undefined) return known
  const shape = shapeOf(info.jsonSchema, { secret: info.secret })
  shapes.set(info, shape)
  return shape
}

const withoutKey = <A>(record: { readonly [key: string]: A }, key: string) => Object.fromEntries(Object.entries(record).filter(([name]) => name !== key))
const withoutPrefix = <A>(record: { readonly [key: string]: A }, prefix: string) =>
  Object.fromEntries(Object.entries(record).filter(([name]) => !name.startsWith(prefix)))

const draftKey = (key: string, path: ReadonlyArray<string>) => `${key}::${path.join('/')}`

/** A setting's whole value after an edit: refused (reason under the row, nothing sent) or saved and read again. */
const applyRoot = (model: ConfigModel, key: string, root: Schema.Json): ConfigStep => {
  const info = infoOf(model, key)
  if (info === undefined) return { model }
  const drafts = withoutPrefix(model.drafts, `${key}::`)
  const problem = problemOf(shapeFor(info), root)
  if (problem !== undefined) {
    return { model: { ...model, notice: '', drafts, pending: { ...model.pending, [key]: root }, errors: { ...model.errors, [key]: problem } } }
  }
  return {
    model: { ...model, drafts, pending: { ...model.pending, [key]: root }, errors: withoutKey(model.errors, key) },
    command: SetConfigValue.make({ key, value: root }),
  }
}

/**
 * Replaces the value at `path` inside a setting and saves the whole setting, unless its shape refuses it: then the
 * edit stays on screen with what to enter instead, and nothing is sent. A `$on` last segment is a value that may be
 * off (`null`) switched on (its default) or off.
 */
const setAt = (model: ConfigModel, key: string, path: ReadonlyArray<string>, value: Schema.Json): ConfigStep => {
  const info = infoOf(model, key)
  const setting = model.settings.find(entry => entry.key === key)
  if (info === undefined || setting === undefined) return { model }
  const root = applyAt({ shape: shapeFor(info), root: model.pending[key] ?? setting.value, path, value, rootDefault: setting.default })
  return applyRoot(model, key, root)
}

/** Takes the value at `path` back out (an optional field's `(default)` entry) and saves the whole setting. */
const unsetAt = (model: ConfigModel, key: string, path: ReadonlyArray<string>): ConfigStep => {
  const setting = model.settings.find(entry => entry.key === key)
  if (setting === undefined || infoOf(model, key) === undefined) return { model }
  return applyRoot(model, key, omitIn(model.pending[key] ?? setting.value, path))
}

const commitAt = (model: ConfigModel, key: string, path: ReadonlyArray<string>, text: string): ConfigStep => {
  const info = infoOf(model, key)
  const setting = model.settings.find(entry => entry.key === key)
  if (info === undefined || setting === undefined) return { model }
  const shape = shapeAt(shapeFor(info), path, model.pending[key] ?? setting.value)
  if (shape === undefined) return { model }
  return Option.match(parseText(shape, text), {
    onNone: () => ({
      model: {
        ...model,
        notice: '',
        drafts: { ...model.drafts, [draftKey(key, path)]: text },
        errors: { ...model.errors, [key]: invalidText(shape, path) },
      },
    }),
    onSome: value => setAt(model, key, path, value),
  })
}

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
  _focusVisible: { borderColor: 'accent' },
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
  groupHead: css.class({ display: 'flex', flexDirection: 'column', gap: 0.25, margin: 0 }),
  // The title and its count on one line; the description and the id below, as before.
  groupHeadRow: css.class({ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 1 }),
  groupToggle: css.class({
    paddingBlock: 0.25,
    paddingInline: 0,
    borderWidth: 0,
    backgroundColor: 'transparent',
    color: 'fg',
    font: 'inherit',
    textAlign: 'left',
    cursor: 'pointer',
    minHeight: '32px',
    _hover: { color: 'accent' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'accent' },
    phone: { minHeight: '44px' },
  }),
  groupCount: css.class({ color: 'fg-muted', fontSize: 'sm' }),
  groupTitle: css.class({ margin: 0, fontSize: 'md', fontWeight: 'semibold' }),
  groupDescription: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm' }),
  groupKey: css.class({ margin: 0, color: 'fg-subtle', fontFamily: 'mono', fontSize: 'xs', overflowWrap: 'anywhere' }),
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
    // A group, list or JSON value takes its own line under the text.
    '&[data-wide="true"]': { gridTemplateColumns: 'minmax(0, 1fr)' },
    phone: { gridTemplateColumns: 'minmax(0, 1fr)' },
  }),
  text: css.class({ display: 'flex', flexDirection: 'column', gap: 0.25, minWidth: 0, fontSize: 'md' }),
  key: css.class({ fontFamily: 'mono', fontSize: 'sm', overflowWrap: 'anywhere' }),
  source: css.class({ color: 'fg-muted', fontSize: 'xs' }),
  control: css.class({ display: 'flex', alignItems: 'flex-start', gap: 1, minWidth: 0, '& > :first-child': { flex: '1 1 auto', minWidth: 0 } }),
  json: css.class(fieldBase, { minHeight: '64px', maxHeight: '160px', overflowY: 'auto', fontFamily: 'mono', fontSize: 'sm', overflowWrap: 'anywhere' }),
  deprecated: css.class({ color: 'warning-ink', fontSize: 'xs' }),
  checkbox: css.class({ width: '18px', height: '18px', margin: 0, accentColor: 'accent', cursor: 'pointer' }),
  portable: css.class({ display: 'flex', flexDirection: 'column', gap: 1 }),
  changes: css.class({ margin: 0, paddingLeft: 3, fontFamily: 'mono', fontSize: 'xs' }),
}

const show = (value: Schema.Json) => (typeof value === 'string' ? value : JSON.stringify(value))

/**
 * A refused value's reason as the field's one sentence. The operation's tag, the hint naming a CLI command, the config
 * path it writes and the Schema trace under it serve the CLI and the MCP tool; a person reading the form gets the
 * reason, and nothing they cannot act on from here.
 */
const refusalSentence = (message: string): string => {
  const reason = (message.split(' — ')[0] ?? message).split('\n')[0] ?? message
  return reason
    .replace(/^[A-Za-z][\w.]*: /u, '')
    .replace(/^[\w.]+: /u, '')
    .replace(/^plugins\.builtin\.[\w.-]+\.config is invalid: /u, '')
    .replace(/\s+/gu, ' ')
    .trim()
}

const sourceText = (setting: EffectiveSetting) =>
  setting.modified
    ? `Modified · ${setting.source}${setting.hasDefault ? ` · default ${show(setting.default)}` : ''}`
    : setting.hasDefault
      ? 'Default'
      : 'Default (computed by the plugin)'

const matches = (model: ConfigModel, setting: EffectiveSetting) => {
  if (model.modifiedOnly && !setting.modified) return false
  const haystack = `${setting.key} ${setting.plugin} ${setting.description}`.toLowerCase()
  return model.query
    .toLowerCase()
    .split(/\s+/)
    .filter(word => word !== '')
    .every(word => haystack.includes(word))
}

/** What a deprecated setting says: since when, when it goes away, why, and what to use instead. */
const deprecationText = (deprecation: { readonly since: string; readonly removeAfter?: string; readonly replacement?: string; readonly reason: string }) =>
  [
    `Deprecated since ${deprecation.since}`,
    deprecation.removeAfter === undefined ? '' : `, removed after ${deprecation.removeAfter}`,
    `. ${deprecation.reason}`,
    deprecation.replacement === undefined ? '' : ` Use ${deprecation.replacement} instead.`,
  ].join('')

const ConfigDef = Html.component({ name: 'Config', model: ConfigModel, message: ConfigMessage })

const rowView = ConfigDef.fragment((h, model: ConfigModel, info: SettingInfo, setting: EffectiveSetting) => {
  const shape = shapeFor(info)
  return h.li
    .key(info.key)
    .class(styles.row)
    .attr('data-modified', setting.modified ? 'true' : 'false')
    .attr('data-key', info.key)
    .attr('data-shape', shape.kind === 'nullable' ? `nullable-${shape.inner.kind}` : shape.kind)
    .attr('data-wide', String(isWide(shape)))
    .attr('data-deprecated', String(info.deprecated !== undefined))
    .children(
      h.div.class(styles.text).children(
        h.label.class(styles.key).attr('for', fieldId(info.key)).children(info.key),
        h.span.children(info.description),
        info.deprecated === undefined
          ? []
          : h.span.class(styles.deprecated).attr('data-setting-deprecated', info.key).children(deprecationText(info.deprecated)),
        h.span.class(styles.source).children(sourceText(setting), info.apply === 'restart' ? ' · restart' : ' · live'),
        setting.note === null ? [] : h.span.class(styles.source).children(setting.note),
        model.errors[info.key] === undefined
          ? []
          : h.span
              .class(inlineError)
              .attr('role', 'alert')
              .children(model.errors[info.key] ?? ''),
      ),
      h.div.class(styles.control).children(
        shapeControl({
          h,
          shape,
          root: model.pending[info.key] ?? setting.value,
          key: info.key,
          label: info.key,
          invalid: model.errors[info.key] !== undefined,
          idOf: path => fieldId(info.key, path),
          draftOf: path => model.drafts[draftKey(info.key, path)],
          events: {
            edited: (path, text) => ConfigMessage.EditedAt({ key: info.key, path, text }),
            committed: (path, text) => ConfigMessage.CommittedAt({ key: info.key, path, text }),
            set: (path, value) => ConfigMessage.SetAt({ key: info.key, path, value }),
            unset: path => ConfigMessage.UnsetAt({ key: info.key, path }),
          },
        }),
        setting.modified && setting.source !== 'env'
          ? Button(h, { props: { type: 'button' }, onPress: ConfigMessage.Reset({ key: info.key }) })
              .attr('id', `reset-${fieldId(info.key)}`)
              .attr('aria-label', `Reset ${info.key} to default`)
              .class(buttonClasses.secondarySm)
              .children('Reset')
          : [],
      ),
    )
})

const portableView = ConfigDef.fragment((h, model: ConfigModel) =>
  h.div.class(styles.portable).children(
    h.div.class(styles.toolbar).children(
      Button(h, { props: { type: 'button' }, onPress: ConfigMessage.Export() })
        .attr('id', 'config-export')
        .class(buttonClasses.secondarySm)
        .children('Export'),
      model.exported === ''
        ? []
        : h.a
            .attr('id', 'config-download')
            .attr('href', `data:application/json;charset=utf-8,${encodeURIComponent(model.exported)}`)
            .attr('download', 'maocode-config.json')
            .children('Download'),
    ),
    model.exported === ''
      ? []
      : h.textarea.attr('id', 'config-exported').attr('aria-label', 'Exported configuration').class(styles.json).attr('rows', '3').value(model.exported),
    h.textarea
      .attr('id', 'config-import')
      .attr('aria-label', 'Configuration to import')
      .attr('placeholder', 'Paste an export (JSON or mao1. string)')
      .class(styles.json)
      .attr('rows', '3')
      .value(model.importText)
      .on('input', ({ value }) => ConfigMessage.ImportTyped({ value })),
    h.div.class(styles.toolbar).children(
      Button(h, { props: { type: 'button', disabled: model.importText.trim() === '' }, onPress: ConfigMessage.Preview() })
        .attr('id', 'config-preview')
        .class(buttonClasses.secondarySm)
        .children('Preview import'),
      Button(h, {
        props: {
          type: 'button',
          disabled: model.preview === null || model.preview.applied || model.preview.changes.every(change => change.action === 'unchanged'),
        },
        onPress: ConfigMessage.Apply(),
      })
        .attr('id', 'config-apply')
        .class(buttonClasses.secondarySm)
        .children('Apply import'),
    ),
    model.preview === null
      ? []
      : h.ul
          .class(styles.changes)
          .attr('id', 'config-preview-changes')
          .children(
            model.preview.changes.map(change =>
              h.li.children(`${change.action} ${change.key} = ${change.to === null ? '—' : show(change.to)} [${change.scope}]`),
            ),
            model.preview.unknownPlugins.map(plugin => h.li.children(plugin.hint)),
            model.preview.missingSecrets.map(alias => h.li.children(`missing secret MAOCODE_SECRET_${alias}`)),
          ),
    model.preview === null ? [] : h.p.attr('id', 'config-import-hint').class(settingsNote).children(model.preview.hint),
  ),
)

export const ConfigNoDeps = ConfigDef.make({
  init: $ =>
    $.set({
      plugins: [],
      settings: [],
      query: PageUrl.read().configQ,
      modifiedOnly: PageUrl.read().configOnly,
      expanded: [],
      drafts: {},
      errors: {},
      pending: {},
      notice: '',
      exported: '',
      importText: '',
      preview: null,
      error: '',
    }).run(LoadConfig.make()),
  update: {
    Loaded: ($, { plugins, settings }) =>
      // A refused edit stays on screen until it is fixed; every other key shows what was read.
      $.evolve({
        plugins,
        settings,
        error: '',
        pending: Object.fromEntries(Object.entries($.model.pending).filter(([key]) => $.model.errors[key] !== undefined)),
      }),
    Typed: ($, { value }) => {
      PageUrl.write({ configQ: value.trim() === '' ? null : value })
      return $.evolve({ query: value })
    },
    ToggledModified: $ => {
      const modifiedOnly = !$.model.modifiedOnly
      PageUrl.write({ configOnly: modifiedOnly ? '1' : null })
      return $.evolve({ modifiedOnly })
    },
    FilteredByUrl: ($, { query, modifiedOnly }) => $.evolve({ query, modifiedOnly }),
    ToggledGroup: ($, { plugin }) =>
      $.evolve({
        expanded: $.model.expanded.includes(plugin) ? $.model.expanded.filter(id => id !== plugin) : [...$.model.expanded, plugin],
      }),
    Drafted: ($, { key, value }) => $.evolve({ drafts: { ...$.model.drafts, [key]: value } }),
    Committed: ($, { key, value }) => step($, commitAt($.model, key, [], value)),
    EditedAt: ($, { key, path, text }) => $.evolve({ drafts: { ...$.model.drafts, [draftKey(key, path)]: text } }),
    CommittedAt: ($, { key, path, text }) => step($, commitAt($.model, key, path, text)),
    SetAt: ($, { key, path, value }) => step($, setAt($.model, key, path, value)),
    UnsetAt: ($, { key, path }) => step($, unsetAt($.model, key, path)),
    Reset: ($, { key }) =>
      $.evolve({
        pending: withoutKey($.model.pending, key),
        drafts: withoutPrefix($.model.drafts, `${key}::`),
        errors: withoutKey($.model.errors, key),
      }).run(UnsetConfigValue.make({ key })),
    Saved: ($, { key, notice }) =>
      $.evolve({
        notice,
        drafts: withoutPrefix(withoutKey($.model.drafts, key), `${key}::`),
        errors: withoutKey($.model.errors, key),
      }).run(LoadConfig.make()),
    Refused: ($, { key, message }) =>
      // A value that was not saved cannot sit under the notice of one that was: the form keeps only what is still true.
      $.evolve({ notice: '', errors: { ...$.model.errors, [key]: refusalSentence(message) } }),
    Export: $ => $.run(ExportConfig.make()),
    Exported: ($, { text }) => $.evolve({ exported: text, error: '' }),
    ImportTyped: ($, { value }) => $.evolve({ importText: value, preview: null }),
    Preview: $ => $.run(ImportConfig.make({ text: $.model.importText, apply: false })),
    Previewed: ($, { result }) => $.evolve({ preview: result, error: '' }).run(...(result.applied ? [LoadConfig.make()] : [])),
    Apply: $ => $.run(ImportConfig.make({ text: $.model.importText, apply: true })),
    Changed: $ => $.run(LoadConfig.make()),
    Failed: ($, { message }) => $.evolve({ error: message }),
  },
  subscriptions: () => [
    // The search and the modified-only filter are what a link carries, so Back and Forward are those two choices again.
    Subscription.make(
      'configUrl',
      PageUrl.changes.pipe(Stream.map(() => ConfigMessage.FilteredByUrl({ query: PageUrl.read().configQ, modifiedOnly: PageUrl.read().configOnly }))),
    ),
    // Another client's write (the CLI over the transport, an agent) reloads the page's view of the settings.
    Subscription.make(
      'configChanges',
      Stream.unwrap(KernelClient.use(client => Effect.succeed(client.stream(configChanges, {})))).pipe(
        Stream.map(() => ConfigMessage.Changed()),
        Stream.catch(() => Stream.empty),
      ),
    ),
  ],
  view: (h, model) => {
    const visible = model.settings.filter(setting => matches(model, setting))
    const byKey = new Map(model.plugins.flatMap(plugin => plugin.settings).map(info => [info.key, info] as const))
    const groups = model.plugins
      .map(plugin => ({ plugin, rows: visible.filter(setting => setting.plugin === plugin.id) }))
      .filter(group => group.rows.length > 0)
    return h.section
      .attr('id', 'config')
      .class(settingsPanel)
      .children(
        h.div.class(styles.toolbar).children(
          h.input
            .attr('type', 'search')
            .attr('id', 'config-search')
            .attr('aria-label', 'Search settings')
            .attr('placeholder', 'Search settings')
            .class(styles.search)
            .value(model.query)
            .on('input', ({ value }) => ConfigMessage.Typed({ value })),
          h.label
            .class(styles.toggle)
            .attr('for', 'config-modified')
            .children(
              h.input
                .attr('type', 'checkbox')
                .attr('id', 'config-modified')
                .class(styles.checkbox)
                .checked(model.modifiedOnly)
                .on('change', () => ConfigMessage.ToggledModified()),
              'Modified',
            ),
        ),
        h.p.attr('id', 'config-count').class(settingsNote).attr('aria-live', 'polite').children(`${visible.length} of ${model.settings.length} settings`),
        model.notice === ''
          ? h.p.attr('id', 'config-notice')
          : h.p.attr('id', 'config-notice').class(settingsNote).attr('role', 'status').children(model.notice),
        groups.map(group => {
          // A group draws its rows once somebody opens it, or while a search or the Modified switch asks for what matches.
          const open = model.query !== '' || model.modifiedOnly || model.expanded.includes(group.plugin.id)
          return h.section
            .class(styles.group)
            .attr('data-plugin', group.plugin.id)
            .children(
              h.div.class(styles.groupHead).children(
                h.div.class(styles.groupHeadRow).children(
                  h.h3
                    .class(styles.groupTitle)
                    .attr('id', `config-group-${group.plugin.id}-title`)
                    .children(
                      h.button
                        .attr('type', 'button')
                        .attr('id', `config-group-${group.plugin.id}`)
                        .attr('aria-expanded', String(open))
                        // The press shows the rows, so the count beside the title is part of what it is called.
                        .attr('aria-labelledby', `config-group-${group.plugin.id}-title config-group-${group.plugin.id}-count`)
                        .class(styles.groupToggle)
                        .on('click', () => ConfigMessage.ToggledGroup({ plugin: group.plugin.id }))
                        .children(group.plugin.title ?? group.plugin.id),
                    ),
                  h.span.class(styles.groupCount).attr('id', `config-group-${group.plugin.id}-count`).children(`${group.rows.length} settings`),
                ),
                group.plugin.description === '' ? [] : h.p.class(styles.groupDescription).children(group.plugin.description),
                h.p.class(styles.groupKey).children(group.plugin.id),
              ),
              open
                ? h.ul.class(styles.list).children(
                    group.rows.flatMap(setting => {
                      const info = byKey.get(setting.key)
                      return info === undefined ? [] : [rowView(h, model, info, setting)]
                    }),
                  )
                : [],
            )
        }),
        groups.length === 0 && model.settings.length > 0 ? h.p.attr('id', 'config-empty').class(settingsNote).children('No setting matches.') : [],
        portableView(h, model),
        model.error === '' ? h.p.attr('id', 'config-error') : h.p.attr('id', 'config-error').class(inlineError).attr('role', 'alert').children(model.error),
      )
  },
})

/** Settings › General on Effect UI: its Commands read and write through the page's connection, provided by the island at mount. */
export const Config = ConfigNoDeps.pipe(
  Component.provide([LoadConfig.layer, SetConfigValue.layer, UnsetConfigValue.layer, ExportConfig.layer, ImportConfig.layer]),
)

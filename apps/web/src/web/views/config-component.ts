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
import { InstallationVersion, installationVersion, type PluginDetail, pluginsConfigure, pluginsInfo } from '@maocode/plugin-manager/contracts'
import { PluginVersions } from '@maocode/plugin-manager/plugin-versions'
import { iconMasks } from '@maocode/web-plugin/icons'
import { SettingsFormProps } from '@maocode/web-plugin/settings-form'
import { registryVersions } from '@maocode/web-plugin/slot-items'
import { classes, inlineError, settingsNote, settingsPanel } from '../design/common.ts'
import { css } from '../design/css.ts'
import { describeError } from '../errors.ts'
import { KernelClient } from '../kernel-client.ts'
import { buttonClasses } from '../ui/button-classes.ts'
import { SettingsGroups } from '../settings-groups.ts'
import { descriptionNodes, fieldId, shapeControl } from './setting-controls.ts'
import { type Shape, SettingShape, type SourceItem } from './setting-shape.ts'
import { SettingSource } from '@maocode/runtime-contracts/settings'
import { TextKit } from '@maocode/runtime-contracts/text'
import { uiContributions } from '@maocode/runtime-contracts/ui'
import { ThemeCard, ThemeCards } from './theme-cards.ts'
import { FrameRate } from '../theme.ts'
import { SelectField } from '@maocode/web-plugin/select-field'

const { applyAt, invalidText, isWide, omitIn, parseText, problemOf, at: shapeAt, of: shapeOf } = SettingShape

/**
 * Settings' settings forms as an Effect UI island (`effect-ui/island.ts`): one plugin's settings (`plugin`), or every
 * plugin's with export and import (General and the search results), each from its Schema with what differs from the
 * defaults and a Reset, over `config.schema`, `config.get`, `config.set`, `config.unset`, `config.export` and
 * `config.import`. Settings' list owns the search and the Modified filter and hands them in; it reads and writes through
 * the page's connection (`plans/30-effect-ui.md`, phase 1).
 */
const ThemeChoice = {
  mode: Schema.optionalKey(Schema.Literals(['system', 'light', 'dark'])),
  name: Schema.optionalKey(Schema.String),
  motion: Schema.optionalKey(Schema.Boolean),
  /** A frame cap for a moving decoration; `null` gives each decoration its own again. */
  fps: Schema.optionalKey(Schema.NullOr(FrameRate)),
}
const decodeFrameRate = Schema.decodeUnknownOption(Schema.NumberFromString.pipe(Schema.decodeTo(FrameRate)))

export const ConfigMessage = UiSchema.TaggedEnum({
  Loaded: {
    plugins: Schema.Array(PluginSettings),
    settings: Schema.Array(EffectiveSetting),
    themes: Schema.Array(ThemeCard),
    /** Which maocode this is (`installation.version`), for General's About; absent when nothing answered. */
    version: Schema.optionalKey(InstallationVersion),
  },
  Failed: { message: Schema.String },
  /** A group's head was pressed: its rows are shown, or hidden again. */
  ToggledGroup: { plugin: Schema.String },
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
  /** The notice's Undo: the last saved edit's setting written back as it was before. */
  Undid: {},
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
  /** Plugin UI registered or left: a field a plugin draws (`SettingControl`) draws with its control, or without it. */
  RegistryChanged: { version: Schema.Number },
  /** An Appearance card or the Motion switch: the page's theme command paints and saves it. */
  ChoseTheme: ThemeChoice,
  /** A plugin the settings registry does not list (installed, or a plugin file): its rows, read from `plugins.info`. */
  LoadedOutside: { plugin: PluginSettings, settings: Schema.Array(EffectiveSetting) },
  /** The ids a setting's declared source lists (`x-source`); `null`: it could not be read, and the list stays free text. */
  LoadedSource: { key: Schema.String, items: Schema.NullOr(Schema.Array(Schema.Struct({ id: Schema.String, label: Schema.String }))) },
})
export type ConfigMessage = typeof ConfigMessage.Type

/**
 * What the form asks of the page: Appearance's choice goes to the page's one theme command (`page.theme.choose`, the
 * rail switch's and the palette's), which paints at once and saves `web.theme`; the form only shows it as chosen.
 */
export const ConfigEvents = UiSchema.TaggedEnum({ ThemeChose: ThemeChoice })
type ConfigEvents = typeof ConfigEvents.Type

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
        Effect.all(
          [
            client.invoke(configSchema, {}),
            client.invoke(configGet, {}),
            // The themes plugins contribute, for Appearance's picker; a page whose layout lists none offers the built-in ones.
            client.invoke(uiContributions, {}).pipe(Effect.orElseSucceed(() => [])),
            // Which maocode this is, for General's About: the same answer the CLI and agents get.
            client.invoke(installationVersion, {}).pipe(Effect.option),
          ],
          { concurrency: 'unbounded' },
        ).pipe(
          Effect.map(([schema, values, entries, version]) => {
            const loaded = { plugins: schema.plugins, settings: values.settings, themes: ThemeCards.of(entries) }
            return Option.match(version, {
              onNone: () => ConfigMessage.Loaded(loaded),
              onSome: answer => ConfigMessage.Loaded({ ...loaded, version: answer }),
            })
          }),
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

export class UnsetConfigValue extends Command.Service<UnsetConfigValue>()('config-island/UnsetConfigValue', {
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

const isRecord = (value: unknown): value is { readonly [key: string]: Schema.Json } => typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * A plugin outside the settings registry as the same rows: one per top-level field of its config Schema, each set
 * value read from the config it runs with. Its writes go through `plugins.configure`, the whole config at once.
 */
export const outsideRows = (detail: PluginDetail) => {
  const schema = isRecord(detail.configSchema) ? detail.configSchema : {}
  const defs = schema['$defs']
  const config = isRecord(detail.config) ? detail.config : {}
  const fields = Object.entries(isRecord(schema['properties']) ? schema['properties'] : {}).flatMap(([name, field]) =>
    isRecord(field) ? [[name, field] as const] : [],
  )
  const infos = fields.map(([name, field]): SettingInfo => {
    const fallback = field['default']
    return {
      key: `${detail.id}.${name}`,
      plugin: detail.id,
      description: typeof field['description'] === 'string' ? field['description'] : '',
      path: [name],
      scopes: ['installation'],
      apply: 'live',
      secret: false,
      hasDefault: fallback !== undefined,
      default: fallback ?? null,
      env: null,
      jsonSchema: defs === undefined ? field : { ...field, $defs: defs },
    }
  })
  return {
    plugin: { id: detail.id, title: detail.name, description: detail.description, settings: infos } satisfies PluginSettings,
    settings: infos.map(info => {
      const set = config[info.path[0] ?? '']
      return {
        key: info.key,
        plugin: detail.id,
        value: set ?? info.default,
        source: set === undefined ? 'default' : 'installation',
        default: info.default,
        hasDefault: info.hasDefault,
        modified: set !== undefined,
        layers: [],
        apply: 'live',
        scopes: info.scopes,
        secret: false,
        description: info.description,
        note: null,
      } satisfies EffectiveSetting
    }),
  }
}

/** One declared source's query (`x-source`), by id: the ids a setting's list may hold. */
export class LoadSource extends Command.Service<LoadSource>()('config-island/LoadSource', {
  args: { source: SettingSource },
  success: ConfigMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ source }: { readonly source: SettingSource }) =>
        client.invokeById(source.operation, source.input ?? {}).pipe(
          Effect.map(answer => ConfigMessage.LoadedSource({ key: SettingShape.sourceKey(source), items: [...SettingShape.sourceItems(source, answer)] })),
          Effect.orElseSucceed(() => ConfigMessage.LoadedSource({ key: SettingShape.sourceKey(source), items: null })),
        )
    }),
  )
}

export class LoadOutside extends Command.Service<LoadOutside>()('config-island/LoadOutside', {
  args: { id: Schema.String },
  success: ConfigMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ id }: { readonly id: string }) =>
        client.invoke(pluginsInfo, { id }).pipe(
          Effect.map(detail => ConfigMessage.LoadedOutside(outsideRows(detail))),
          Effect.catch(error => Effect.succeed(ConfigMessage.Failed({ message: describeError(error) }))),
        )
    }),
  )
}

/** A plugin outside the registry saves its whole config: `null` restores its defaults. */
export class ConfigureOutside extends Command.Service<ConfigureOutside>()('config-island/ConfigureOutside', {
  args: { id: Schema.String, key: Schema.String, config: Schema.NullOr(Schema.Json) },
  success: ConfigMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ id, key, config }: { readonly id: string; readonly key: string; readonly config: Schema.Json | null }) =>
        client.invoke(pluginsConfigure, { id, config }).pipe(
          Effect.map(() => ConfigMessage.Saved({ key, notice: `Saved ${key}.` })),
          Effect.catch(error => Effect.succeed(ConfigMessage.Refused({ key, message: describeError(error) }))),
        )
    }),
  )
}

const ConfigModel = Schema.Struct({
  plugins: Schema.Array(PluginSettings),
  /** Plugins the registry does not list, whose rows came from `plugins.info` and save through `plugins.configure`. */
  outside: Schema.Array(Schema.String),
  /** Which maocode this is, for General's About; `null` until read. */
  version: Schema.NullOr(InstallationVersion),
  /** The ids each declared source listed, by source; `null`: unreadable, so its lists stay free text. */
  sources: Schema.Record(Schema.String, Schema.NullOr(Schema.Array(Schema.Struct({ id: Schema.String, label: Schema.String })))),
  settings: Schema.Array(EffectiveSetting),
  /** The themes Appearance offers: the built-in ones, then the contributed ones. */
  themes: Schema.Array(ThemeCard),
  /** The groups a person opened, by plugin id: presentation only, so it stays out of the address bar. */
  expanded: Schema.Array(Schema.String),
  /** Text a field holds while it is edited, by key; committed on change (Enter or leaving the field). */
  drafts: Schema.Record(Schema.String, Schema.String),
  /** A refused value's reason, under its row. */
  errors: Schema.Record(Schema.String, Schema.String),
  /** A setting's whole value as the form last edited it, until the next read: a second edit builds on the first. */
  pending: Schema.Record(Schema.String, Schema.Json),
  notice: Schema.String,
  /** What the last write replaced, for the notice's Undo: its value, or none when it was the default. */
  undo: Schema.NullOr(Schema.Struct({ key: Schema.String, value: Schema.optionalKey(Schema.Json) })),
  exported: Schema.String,
  importText: Schema.String,
  preview: Schema.NullOr(ImportResult),
  error: Schema.String,
  /** The page registry's version the form last drew with. */
  registry: Schema.Number,
})
type ConfigModel = typeof ConfigModel.Type

/** The Commands the panel runs, and the services their layers provide at mount. */
type ConfigService = LoadConfig | SetConfigValue | UnsetConfigValue | ExportConfig | ImportConfig | LoadOutside | ConfigureOutside | LoadSource

/** A step the panel takes: the Model it holds, and the one Command it runs when the step writes something. */
interface ConfigStep {
  readonly model: ConfigModel
  readonly command?: Command.Command<ConfigMessage, ConfigService>
}

/** What an update handler changes: the step a decision becomes, with its Command when the decision writes. */
interface ConfigSetter {
  set(model: ConfigModel): Component.Step<ConfigModel, ConfigMessage, ConfigEvents, any, any>
}

const step = (apply: ConfigSetter, next: ConfigStep): Component.Step<ConfigModel, ConfigMessage, ConfigEvents, any, any> =>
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

/** Every source a shape declares, nested ones too. */
const sourcesIn = (shape: Shape): ReadonlyArray<SettingSource> => {
  switch (shape.kind) {
    case 'list':
      return [...(shape.source === undefined ? [] : [shape.source]), ...sourcesIn(shape.item)]
    case 'object':
      return [...(shape.source === undefined ? [] : [shape.source]), ...shape.fields.flatMap(field => sourcesIn(field.shape))]
    case 'nullable':
      return sourcesIn(shape.inner)
    case 'record':
      return sourcesIn(shape.value)
    case 'union':
      return shape.variants.flatMap(variant => sourcesIn(variant.shape))
    default:
      return []
  }
}

/** The sources these settings declare that nobody asked for yet, by key: one read each. */
const unaskedSources = (plugins: ReadonlyArray<PluginSettings>, sources: ConfigModel['sources']): ReadonlyMap<string, SettingSource> => {
  const asked = new Map<string, SettingSource>()
  for (const info of plugins.flatMap(plugin => plugin.settings))
    for (const source of sourcesIn(shapeFor(info))) {
      const key = SettingShape.sourceKey(source)
      if (!(key in sources) && !asked.has(key)) asked.set(key, source)
    }
  return asked
}

/** The ids a source listed, for the controls: `undefined` until read or when unreadable. */
const sourceOf =
  (model: ConfigModel) =>
  (source: SettingSource): ReadonlyArray<SourceItem> | undefined =>
    model.sources[SettingShape.sourceKey(source)] ?? undefined

const withoutKey = <A>(record: { readonly [key: string]: A }, key: string) => Object.fromEntries(Object.entries(record).filter(([name]) => name !== key))
const withoutPrefix = <A>(record: { readonly [key: string]: A }, prefix: string) =>
  Object.fromEntries(Object.entries(record).filter(([name]) => !name.startsWith(prefix)))

const draftKey = (key: string, path: ReadonlyArray<string>) => `${key}::${path.join('/')}`

/** The config an outside plugin saves after one field changed: every field it sets, this one replaced (or left out). */
const outsideConfig = (model: ConfigModel, plugin: string, key: string, value: Schema.Json | undefined): Schema.Json | null => {
  const entries = model.settings.flatMap(setting => {
    const name = infoOf(model, setting.key)?.path[0]
    if (setting.plugin !== plugin || name === undefined) return []
    if (setting.key === key) return value === undefined ? [] : [[name, value] as const]
    return setting.modified ? [[name, model.pending[setting.key] ?? setting.value] as const] : []
  })
  return entries.length === 0 ? null : Object.fromEntries(entries)
}

/** The write a setting's new value (`undefined`: its default again) takes: `config.set` / `config.unset`, or `plugins.configure`. */
const writeOf = (model: ConfigModel, key: string, value: Schema.Json | undefined) => {
  const plugin = infoOf(model, key)?.plugin ?? ''
  if (model.outside.includes(plugin)) return ConfigureOutside.make({ id: plugin, key, config: outsideConfig(model, plugin, key, value) })
  return value === undefined ? UnsetConfigValue.make({ key }) : SetConfigValue.make({ key, value })
}

/** What a write to `key` replaces: the value a file layer sets, or nothing when the setting is at its default. */
const undoOf = (model: ConfigModel, key: string): ConfigModel['undo'] => {
  const setting = model.settings.find(entry => entry.key === key)
  if (setting === undefined) return null
  return setting.modified ? { key, value: setting.value } : { key }
}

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
    model: { ...model, drafts, pending: { ...model.pending, [key]: root }, errors: withoutKey(model.errors, key), undo: undoOf(model, key) },
    command: writeOf(model, key, root),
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

const reset = (apply: ConfigSetter & { readonly model: ConfigModel }, key: string) =>
  apply
    .set({
      ...apply.model,
      pending: withoutKey(apply.model.pending, key),
      drafts: withoutPrefix(apply.model.drafts, `${key}::`),
      errors: withoutKey(apply.model.errors, key),
      undo: undoOf(apply.model, key),
    })
    .run(writeOf(apply.model, key, undefined))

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
  notice: css.class({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }),
  group: css.class({ display: 'flex', flexDirection: 'column', gap: 1, margin: 0 }),
  groupHead: css.class({ display: 'flex', flexDirection: 'column', gap: 0.25, margin: 0 }),
  // The title and its count on one line; the description and the id below, as before.
  groupHeadRow: css.class({ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 1 }),
  groupCount: css.class({ color: 'fg-muted', fontSize: 'sm' }),
  groupTitle: css.class({ margin: 0, fontSize: 'md', fontWeight: 'semibold' }),
  // A sidebar-wide Settings lists the plugins as an extension list does (VS Code): one line each, the whole text its tooltip.
  groupDescription: css.class({
    margin: 0,
    color: 'fg-muted',
    fontSize: 'sm',
    paneTight: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  }),
  // DSH's settings rows: no box around them, a hairline between, the words left and the control right.
  // The rows measure the list, not the window: a Settings dialog, tab or docked half each has its own width.
  list: css.class({ margin: 0, padding: 0, listStyle: 'none', containerType: 'inline-size' }),
  row: css.class({
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 260px)',
    alignItems: 'center',
    columnGap: 4,
    rowGap: 1,
    paddingBlock: 2,
    paddingInline: 0,
    '& + &': { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' },
    // DSH's override mark: a thin accent rule at the row's start while it differs from the default.
    '&[data-modified="true"]': { paddingLeft: 1.5, borderLeftWidth: '2px', borderLeftStyle: 'solid', borderLeftColor: 'accent' },
    // A group, list or JSON value takes its own line under the text.
    '&[data-wide="true"]': { gridTemplateColumns: 'minmax(0, 1fr)' },
    phone: { gridTemplateColumns: 'minmax(0, 1fr)' },
    // A docked Settings (sidebar, stacked half): the control goes under the words, as on a phone.
    paneNarrow: { gridTemplateColumns: 'minmax(0, 1fr)' },
    // Beside its words only while the row holds both, else under them (VS Code's settings editor): a 260 px control
    // column left the desktop dialog's words a ~90 px column.
    '@container (inline-size < 40rem)': { gridTemplateColumns: 'minmax(0, 1fr)' },
  }),
  text: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, minWidth: 0 }),
  label: css.class({ color: 'fg', fontSize: 'md', fontWeight: 'medium', overflowWrap: 'anywhere' }),
  description: css.class({ color: 'fg-muted', fontSize: 'sm', lineHeight: 'normal' }),
  source: css.class({ color: 'fg-subtle', fontSize: 'xs' }),
  control: css.class({
    display: 'flex',
    alignItems: 'flex-start',
    gap: 1,
    minWidth: 0,
    '& > :first-child': { flex: '1 1 auto', minWidth: 0 },
    // A table, group or list keeps the row's whole width once Reset would squeeze it (a phone, a docked half): Reset wraps under.
    '[data-wide="true"] > &': { flexWrap: 'wrap', '& > :first-child': { flexBasis: '420px' } },
  }),
  json: css.class(fieldBase, { minHeight: '64px', maxHeight: '160px', overflowY: 'auto', fontFamily: 'mono', fontSize: 'sm', overflowWrap: 'anywhere' }),
  // A font-size row's sample: a card of conversation text across the row, at the size being typed.
  preview: css.class({
    gridColumn: '1 / -1',
    margin: 0,
    paddingBlock: 1,
    paddingInline: 1.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    color: 'fg',
    lineHeight: 'base',
  }),
  portable: css.class({ display: 'flex', flexDirection: 'column', gap: 1 }),
  changes: css.class({ margin: 0, paddingLeft: 3, fontFamily: 'mono', fontSize: 'xs' }),
  // DSH's General: a topic heading over its rows, the rows always shown.
  topic: css.class({ display: 'flex', flexDirection: 'column', margin: 0 }),
  offRow: css.class({ display: 'flex', alignItems: 'center', gap: 1, paddingLeft: 3 }),
  // The column's gap already parts the topics (DSH's General): a heading adds no space of its own above it.
  topicTitle: css.class({ margin: 0, paddingBottom: 0.5, fontSize: 'lg', fontWeight: 'semibold' }),
  // DSH's Appearance: three cards, the chosen one with a strong border and a check.
  modes: css.class({ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 1.5, paddingBlock: 1.5, maxWidth: '520px' }),
  mode: css.class({
    position: 'relative',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    gap: 1,
    minHeight: '44px',
    paddingBlock: 1.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    color: 'fg',
    font: 'inherit',
    fontSize: 'md',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'accent' },
    // The chosen card: a strong border doubled by an outline, so the cards never shift (DSH's selected appearance).
    '&[aria-checked="true"]': { borderColor: 'fg', outlineWidth: '1px', outlineStyle: 'solid', outlineColor: 'fg' },
  }),
  modeIcon: css.class({ width: '20px', height: '20px', color: 'fg-muted' }),
  modeCheck: css.class({ position: 'absolute', top: '6px', right: '6px', width: '14px', height: '14px', color: 'fg' }),
  // The theme picker: a card per theme, its preview split light | dark like GitHub's and VS Code's pickers, so a theme
  // made for one scheme reads as such; the chosen one outlined as the mode cards are.
  themes: css.class({
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(144px, 1fr))',
    gap: 1.5,
    margin: 0,
    paddingBlock: 1.5,
    phone: { gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' },
  }),
  theme: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 0.75,
    minHeight: '44px',
    padding: 0.75,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    color: 'fg',
    font: 'inherit',
    fontSize: 'sm',
    textAlign: 'left',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'accent' },
    '&[aria-checked="true"]': { borderColor: 'fg', outlineWidth: '1px', outlineStyle: 'solid', outlineColor: 'fg' },
  }),
  themePreview: css.class({
    display: 'flex',
    height: '64px',
    overflow: 'hidden',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'sm',
  }),
  themeHalf: css.class({ display: 'grid', gridTemplateColumns: '28% minmax(0, 1fr)', flex: '1 1 0px', minWidth: 0 }),
  themeSide: css.class({ borderRightWidth: '1px', borderRightStyle: 'solid' }),
  themeBody: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, padding: 0.75 }),
  themeLine: css.class({ height: '4px', borderRadius: 'xs' }),
  themeAccent: css.class({ width: '20px', height: '8px', marginTop: 'auto', borderRadius: 'xs' }),
  themeName: css.class({ display: 'flex', alignItems: 'center', gap: 0.5, minWidth: 0, overflowWrap: 'anywhere' }),
  themeGlyph: css.class({ flex: 'none', width: '12px', height: '12px', color: 'fg-muted' }),
  // The Motion switch and its frame rate on one line that never wraps; a phone puts the line under the row's words.
  motionLine: css.class({ display: 'flex', alignItems: 'center', gap: 2, flexWrap: 'nowrap', whiteSpace: 'nowrap', minWidth: 0 }),
  frameRate: css.class({ display: 'inline-flex', alignItems: 'center', gap: 1, flex: 'none' }),
  frameRateLabel: css.class({ color: 'fg-muted', fontSize: 'sm' }),
  themeFold: css.class({
    alignItems: 'center',
    boxSizing: 'border-box',
    maxWidth: '520px',
    minHeight: '36px',
    paddingBlock: 0,
    fontSize: 'md',
    phone: { minHeight: '44px' },
  }),
  themeFoldLabel: css.class({ color: 'fg' }),
  themeFoldValue: css.class({ marginInlineStart: 'auto', color: 'fg-muted' }),
  // A collapsible group: the whole head is the button, its chevron turning as it opens.
  groupButton: css.class({
    display: 'flex',
    alignItems: 'flex-start',
    gap: 1,
    width: '100%',
    minHeight: '44px',
    paddingBlock: 1,
    paddingInline: 1,
    marginInline: -1,
    borderWidth: 0,
    borderRadius: 'md',
    backgroundColor: 'transparent',
    color: 'fg',
    font: 'inherit',
    textAlign: 'left',
    cursor: 'pointer',
    boxSizing: 'content-box',
    _hover: { backgroundColor: 'bg-hover' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'accent' },
  }),
  groupChevron: css.class({
    flex: 'none',
    width: '16px',
    height: '16px',
    marginTop: 0.25,
    color: 'fg-muted',
    transitionProperty: 'transform',
    transitionDuration: 'fast',
    '[aria-expanded="true"] > &': { transform: 'rotate(90deg)' },
  }),
  groupText: css.class({ display: 'flex', flexDirection: 'column', gap: 0.25, minWidth: 0 }),
  // About's facts: a term column and its value, as the plugin sheet lists a plugin's (VS Code's About dialog in a row).
  facts: css.class({
    display: 'grid',
    gridTemplateColumns: 'max-content minmax(0, 1fr)',
    columnGap: 3,
    rowGap: 0.75,
    margin: 0,
    paddingBlock: 1.5,
    fontSize: 'md',
    '& dt': { color: 'fg-muted' },
    '& dd': { margin: 0, overflowWrap: 'anywhere', fontVariantNumeric: 'tabular-nums' },
  }),
  commit: css.class({ fontFamily: 'mono', fontSize: 'sm', color: 'accent', _hover: { textDecoration: 'underline' } }),
}

/**
 * Settings › General as DSH's General draws it: the web UI's own settings under topic headings, always open, each with
 * a name a person reads. A `web.*` setting no topic names lands under More, so a new one is never dropped.
 */
const generalTopics: ReadonlyArray<{
  readonly title: string
  readonly keys: ReadonlyArray<{ readonly key: string; readonly label: string; readonly unit?: string; readonly preview?: 'font-size' }>
}> = [
  {
    title: 'Basics',
    keys: [
      { key: 'web.settingsOpensIn', label: 'Open Settings in' },
      { key: 'web.busyEnter', label: 'Enter while a turn runs' },
    ],
  },
  {
    title: 'Appearance',
    keys: [
      { key: 'web.theme', label: 'Appearance' },
      { key: 'web.fontSize', label: 'Font size', unit: 'px', preview: 'font-size' },
    ],
  },
  { title: 'Transcript', keys: [{ key: 'web.toolCalls', label: 'Finished turns' }] },
  {
    title: 'Layout',
    keys: [
      { key: 'web.regions', label: 'Page regions' },
      { key: 'web.statusChips', label: 'Status bar chips' },
    ],
  },
]
const generalPlugin = 'web'

const themeModes = [
  { mode: 'light', label: 'Light', icon: iconMasks.sun },
  { mode: 'dark', label: 'Dark', icon: iconMasks.moon },
  { mode: 'system', label: 'System', icon: iconMasks.monitor },
] as const

const themeKey = 'web.theme'
const ThemeValue = Schema.Struct({
  mode: Schema.String,
  name: Schema.optionalKey(Schema.String),
  motion: Schema.optionalKey(Schema.Boolean),
  fps: Schema.optionalKey(FrameRate),
})
const themeModeOf = (value: Schema.Json): string =>
  Option.match(Schema.decodeUnknownOption(ThemeValue)(value), { onNone: () => 'system', onSome: theme => theme.mode })
const themeNameOf = (value: Schema.Json): string =>
  Option.match(Schema.decodeUnknownOption(ThemeValue)(value), { onNone: () => 'default', onSome: theme => theme.name ?? 'default' })

/** Motion is on unless saved as false (the page moves an animated theme then), so the switch shows on with nothing saved. */
const motionShown = (value: Schema.Json): Schema.Json =>
  Option.match(Schema.decodeUnknownOption(ThemeValue)(value), {
    onNone: () => value,
    onSome: theme => (theme.motion === undefined ? { ...theme, motion: true } : value),
  })

const motionOn = (value: Schema.Json): boolean =>
  Option.match(Schema.decodeUnknownOption(ThemeValue)(value), { onNone: () => true, onSome: theme => theme.motion !== false })

/** The saved frame cap as the select's value; `''` is Auto, each decoration at its own. */
const frameRateOf = (value: Schema.Json): string =>
  Option.match(Schema.decodeUnknownOption(ThemeValue)(value), { onNone: () => '', onSome: theme => (theme.fps === undefined ? '' : String(theme.fps)) })

const frameRateOptions = [{ value: '', label: 'Auto' }, ...FrameRate.literals.map(rate => ({ value: String(rate), label: `${rate} fps` }))]

/** `web.theme` as the form shows it once a choice lands on what it read: the value the page's theme command saves. */
const themeAfter = (
  model: ConfigModel,
  asked: { readonly mode?: string; readonly name?: string; readonly motion?: boolean; readonly fps?: typeof FrameRate.Type | null },
): Schema.Json => {
  const current = model.pending[themeKey] ?? model.settings.find(setting => setting.key === themeKey)?.value ?? null
  const read = Option.getOrElse(Schema.decodeUnknownOption(ThemeValue)(current), (): typeof ThemeValue.Type => ({ mode: 'system' }))
  const [mode, name, motion] = [asked.mode ?? read.mode, asked.name ?? read.name ?? 'default', asked.motion ?? read.motion]
  const fps = asked.fps === undefined ? read.fps : (asked.fps ?? undefined)
  const moving = motion === undefined ? { mode, name } : { mode, name, motion }
  return fps === undefined ? moving : { ...moving, fps }
}

/**
 * The `<id>.enabled` switches this page leaves out: a core plugin cannot be turned off, and a plugin that hosts the web
 * UI would pull the page out from under the person pressing it (owner r26 #6). `mao plugins disable <id>` still does.
 */
const lockedSwitches = (plugins: ReadonlyArray<PluginSettings>): ReadonlySet<string> =>
  new Set(plugins.flatMap(plugin => (plugin.core === true || plugin.hosts?.includes('web') === true ? [`${plugin.id}.enabled`] : [])))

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

const layerWords = {
  default: 'Default',
  installation: 'Installation',
  profile: 'Profile',
  project: 'Project',
  thread: 'Thread',
  env: 'Environment',
} satisfies Record<EffectiveSetting['source'], string>

/** The strongest loaded layer that sets the value at `path` inside a setting, in a person's words. */
const layerOf = (setting: EffectiveSetting, path: ReadonlyArray<string>): string | undefined => {
  const layer = setting.layers.findLast(each => each.active && SettingShape.getIn(each.value, path) !== null)
  return layer === undefined ? undefined : layerWords[layer.source]
}

const sourceText = (setting: EffectiveSetting) => `Set in ${setting.source}${setting.hasDefault ? ` · default ${show(setting.default)}` : ''}`

/** The words a shape's nested fields carry (their keys, titles and descriptions), so a search finds a setting by what is inside it. */
const nestedWords = (shape: Shape): ReadonlyArray<string> => {
  switch (shape.kind) {
    case 'object':
      return shape.fields.flatMap(field => [field.name, field.title, field.description, ...nestedWords(field.shape)])
    case 'nullable':
      return nestedWords(shape.inner)
    case 'list':
      return nestedWords(shape.item)
    case 'record':
      return nestedWords(shape.value)
    case 'union':
      return shape.variants.flatMap(variant => [variant.label, ...nestedWords(variant.shape)])
    default:
      return []
  }
}

const matches = (props: SettingsFormProps, setting: EffectiveSetting, info: SettingInfo | undefined) => {
  if (props.plugin !== '' && setting.plugin !== props.plugin) return false
  if (props.modifiedOnly && !setting.modified) return false
  if (props.omit?.includes(setting.key) === true) return false
  const nested = info === undefined || props.query === '' ? [] : nestedWords(shapeFor(info))
  const haystack = [SettingsGroups.labelOf(setting.key), setting.key, setting.plugin, setting.description, ...nested].join(' ').toLowerCase()
  return props.query
    .toLowerCase()
    .split(/\s+/)
    .filter(word => word !== '')
    .every(word => haystack.includes(word))
}

const ConfigDef = Html.component({ name: 'Config', props: SettingsFormProps, model: ConfigModel, message: ConfigMessage, events: ConfigEvents })

/** A General row's extras: the name a person reads, a number's unit, and a sample of text the value sizes. */
interface RowOptions {
  readonly label?: string
  readonly unit?: string
  readonly preview?: 'font-size'
}

/** The size a font-size preview draws: the number being typed while it is one the setting takes, else the value. */
const previewSize = (root: Schema.Json, draft: string | undefined, shape: Shape): number => {
  const typed = draft === undefined ? Number.NaN : Number(draft)
  const inRange = (value: number) =>
    Number.isInteger(value) &&
    (shape.kind !== 'number' || ((shape.minimum === undefined || value >= shape.minimum) && (shape.maximum === undefined || value <= shape.maximum)))
  if (inRange(typed)) return typed
  return typeof root === 'number' ? root : 14
}

const rowView = ConfigDef.fragment((h, model: ConfigModel, info: SettingInfo, setting: EffectiveSetting, options: RowOptions = {}) => {
  const shape = shapeFor(info)
  const label = options.label
  return h.li
    .key(info.key)
    .class(styles.row)
    .attr('data-modified', setting.modified ? 'true' : 'false')
    .attr('data-key', info.key)
    .attr('data-shape', shape.kind === 'nullable' ? `nullable-${shape.inner.kind}` : shape.kind)
    .attr('data-wide', String(isWide(shape)))
    .children(
      h.div.class(styles.text).children(
        // A person reads the setting's name; its key stays in the tooltip and in the search.
        h.label
          .class(styles.label)
          .attr('for', fieldId(info.key))
          .attr('data-tip', info.key)
          .children(label ?? SettingsGroups.labelOf(info.key)),
        info.description === ''
          ? []
          : h.span
              .class(styles.description)
              .attr('data-setting-description', info.key)
              .children(...descriptionNodes(h, info.description)),
        setting.modified || info.apply === 'restart'
          ? h.span
              .class(styles.source)
              .children(
                [setting.modified ? sourceText(setting) : '', info.apply === 'restart' ? 'applies after a restart' : '']
                  .filter(part => part !== '')
                  .join(' · '),
              )
          : [],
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
          unit: options.unit,
          invalid: model.errors[info.key] !== undefined,
          // With no default of its own, an unset setting reads Default, and picking Default unsets it again.
          optional: !info.hasDefault,
          sourceOf: sourceOf(model),
          layerOf: path => layerOf(setting, path),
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
      options.preview === undefined
        ? []
        : h.p
            .class(styles.preview)
            .attr('data-font-preview', info.key)
            .attr('aria-hidden', 'true')
            .style({ fontSize: `${previewSize(model.pending[info.key] ?? setting.value, model.drafts[draftKey(info.key, [])], shape)}px` })
            .children('The conversation reads at this size, in the thread and in the composer.'),
    )
})

/** The last save's one line, with Undo while it can still write back what it replaced (Linear's and Notion's undo toast). */
// An empty notice takes no slot in the column's gap: General's topics sit at the column's own rhythm.
const noticeView = ConfigDef.fragment((h, model: ConfigModel) =>
  model.notice === ''
    ? h.p.attr('id', 'config-notice').attr('hidden', '')
    : h.div
        .class(styles.notice)
        .attr('role', 'status')
        .children(
          h.p.attr('id', 'config-notice').class(settingsNote).children(model.notice),
          model.undo === null
            ? []
            : h.button
                .attr('type', 'button')
                .attr('id', 'config-undo')
                .attr('aria-label', `Undo the change to ${model.undo.key}`)
                .class(buttonClasses.ghostXs)
                .on('click', () => ConfigMessage.Undid())
                .children('Undo'),
        ),
)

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

/** One half of a theme card's preview: the page, its sidebar, two lines of text and the accent, in one scheme's colours. */
const themeHalfView = ConfigDef.fragment((h, swatch: ThemeCard['light'], scheme: 'light' | 'dark') =>
  swatch === null
    ? []
    : h.span
        .class(styles.themeHalf)
        .attr('data-theme-preview', scheme)
        .style({ backgroundColor: swatch.bg })
        .children(
          h.span.class(styles.themeSide).style({ backgroundColor: swatch.panel, borderRightColor: swatch.line }),
          h.span
            .class(styles.themeBody)
            .children(
              h.span.class(styles.themeLine).style({ backgroundColor: swatch.text, width: '80%' }),
              h.span.class(styles.themeLine).style({ backgroundColor: swatch.muted, width: '55%' }),
              h.span.class(styles.themeAccent).style({ backgroundColor: swatch.accent }),
            ),
        ),
)

/** A theme as a card of the picker: its preview, light | dark (or the one scheme it is made for), and its name. */
const themeCardView = ConfigDef.fragment((h, card: ThemeCard, chosen: boolean) =>
  h.button
    .key(card.id)
    .attr('type', 'button')
    .attr('role', 'radio')
    .attr('aria-checked', String(chosen))
    .attr('data-theme-name', card.id)
    .class(styles.theme)
    .on('click', () => ConfigMessage.ChoseTheme({ name: card.id }))
    .children(
      h.span
        .class(styles.themePreview)
        .attr('aria-hidden', 'true')
        .children(themeHalfView(h, card.light, 'light'), themeHalfView(h, card.dark, 'dark')),
      h.span
        .class(styles.themeName)
        .children(
          card.title,
          card.picture
            ? h.span
                .class(classes(iconMasks.image, styles.themeGlyph))
                .attr('data-tip', 'Draws a picture behind the conversation')
                .attr('aria-label', 'Draws a picture behind the conversation')
            : [],
        ),
    ),
)

/**
 * The fold the themes sit under, kept with the plugin groups' open state. Owner round 38 item 11: Appearance is Light,
 * Dark and System (DSH's three cards, macOS's Appearance); the themes are a second choice most people make once, so they
 * fold under one row that names the chosen one (GitHub's Theme preferences, Linear's Interface theme).
 */
const themesFold = 'web.theme:themes'

/** General's Appearance: Light, Dark and System as cards (a radio group), the themes folded under one row, then Motion. */
const appearanceView = ConfigDef.fragment((h, model: ConfigModel, info: SettingInfo, setting: EffectiveSetting) => {
  const root = model.pending[info.key] ?? setting.value
  const chosen = themeModeOf(root)
  const shape = shapeFor(info)
  const motionShape = shape.kind === 'object' ? shape.fields.find(field => field.name === 'motion')?.shape : undefined
  const fpsShape = shape.kind === 'object' ? shape.fields.find(field => field.name === 'fps')?.shape : undefined
  const chosenName = themeNameOf(root)
  const themesOpen = model.expanded.includes(themesFold)
  return h.li
    .key(info.key)
    .class(styles.topic)
    .attr('data-key', info.key)
    .attr('data-modified', String(setting.modified))
    .children(
      h.div
        .class(styles.modes)
        .attr('role', 'radiogroup')
        .attr('aria-label', 'Appearance')
        .attr('id', fieldId(info.key, ['mode']))
        .children(
          themeModes.map(entry =>
            h.button
              .key(entry.mode)
              .attr('type', 'button')
              .attr('role', 'radio')
              .attr('aria-checked', String(chosen === entry.mode))
              .attr('data-theme-mode', entry.mode)
              .class(styles.mode)
              .on('click', () => ConfigMessage.ChoseTheme({ mode: entry.mode }))
              .children(
                h.span.class(classes(entry.icon, styles.modeIcon)).attr('aria-hidden', 'true'),
                entry.label,
                chosen === entry.mode ? h.span.class(classes(iconMasks.check, styles.modeCheck)).attr('aria-hidden', 'true') : [],
              ),
          ),
        ),
      h.button
        .attr('type', 'button')
        .attr('id', 'config-themes')
        .attr('aria-expanded', String(themesOpen))
        .attr('aria-controls', fieldId(info.key, ['name']))
        .class(classes(styles.groupButton, styles.themeFold))
        .on('click', () => ConfigMessage.ToggledGroup({ plugin: themesFold }))
        .children(
          h.span.class(classes(iconMasks.chevron, styles.groupChevron)).attr('aria-hidden', 'true'),
          h.span.class(styles.themeFoldLabel).children('Theme'),
          h.span.class(styles.themeFoldValue).children(model.themes.find(card => card.id === chosenName)?.title ?? chosenName),
        ),
      themesOpen
        ? h.div
            .class(styles.themes)
            .attr('role', 'radiogroup')
            .attr('aria-label', 'Theme')
            .attr('id', fieldId(info.key, ['name']))
            .children(model.themes.map(card => themeCardView(h, card, chosenName === card.id)))
        : [],
      motionShape === undefined
        ? []
        : h.div.class(styles.row).children(
            h.div.class(styles.text).children(
              h.label
                .class(styles.label)
                .attr('for', fieldId(info.key, ['motion']))
                .children('Motion'),
            ),
            h.div.class(styles.control).children(
              h.div.class(styles.motionLine).children(
                shapeControl({
                  h,
                  shape: motionShape,
                  root: motionShown(root),
                  path: ['motion'],
                  key: info.key,
                  label: `${info.key} motion`,
                  invalid: model.errors[info.key] !== undefined,
                  idOf: path => fieldId(info.key, path),
                  draftOf: path => model.drafts[draftKey(info.key, path)],
                  events: {
                    edited: (path, text) => ConfigMessage.EditedAt({ key: info.key, path, text }),
                    committed: (path, text) => ConfigMessage.CommittedAt({ key: info.key, path, text }),
                    set: (_path, value) => ConfigMessage.ChoseTheme({ motion: value === true }),
                    unset: () => ConfigMessage.ChoseTheme({ motion: false }),
                  },
                }),
                // The cap tunes the switch beside it, so it shows only while motion is on (macOS's Reduce motion keeps its
                // options together): a compact select, Auto first, never a segmented row that wraps (owner round 40).
                fpsShape === undefined || !motionOn(root)
                  ? []
                  : h.span.class(styles.frameRate).children(
                      h.span.class(styles.frameRateLabel).attr('aria-hidden', 'true').children('Frame rate'),
                      SelectField(h, {
                        key: fieldId(info.key, ['fps']),
                        props: { id: fieldId(info.key, ['fps']), label: 'Frame rate', value: frameRateOf(root), options: frameRateOptions },
                        onEmit: event => ConfigMessage.ChoseTheme({ fps: Option.getOrNull(decodeFrameRate(event.value)) }),
                      }),
                    ),
              ),
            ),
          ),
      model.errors[info.key] === undefined
        ? []
        : h.span
            .class(inlineError)
            .attr('role', 'alert')
            .children(model.errors[info.key] ?? ''),
    )
})

/**
 * General's About: which maocode this is, from `installation.version` (the CLI and agents ask the same operation). A
 * commit links to its GitHub page; what nobody could tell reads as unknown, never as missing (golden rule 19).
 */
const aboutView = ConfigDef.fragment((h, version: InstallationVersion) =>
  h.section
    .key('general-about')
    .class(styles.topic)
    .attr('data-general-topic', 'About')
    .attr('aria-labelledby', 'general-about')
    .children(
      h.h3.class(styles.topicTitle).attr('id', 'general-about').children('About'),
      h.dl
        .class(styles.facts)
        .attr('id', 'config-version')
        .children(
          h.dt.children('Version'),
          h.dd.attr('data-version', version.version).children(`maocode ${version.version}`),
          h.dt.children('Commit'),
          h.dd.children(
            version.commit === null || version.commitUrl === null
              ? h.span.class(styles.source).children('Unknown')
              : h.a
                  .attr('id', 'config-version-commit')
                  .attr('href', version.commitUrl)
                  .attr('target', '_blank')
                  .attr('rel', 'noreferrer')
                  .class(styles.commit)
                  .children(version.commit.slice(0, 12)),
          ),
          h.dt.children('Released'),
          h.dd
            .attr('id', 'config-version-released')
            .children(version.releasedAt === null ? 'Unknown' : PluginVersions.whenText(Date.parse(version.releasedAt))),
        ),
    ),
)

/** General's topics: the web UI's settings under DSH's headings, every row shown. */
const generalView = ConfigDef.fragment((h, model: ConfigModel, byKey: ReadonlyMap<string, SettingInfo>) => {
  const settingOf = new Map(model.settings.map(setting => [setting.key, setting] as const))
  const named = new Set(generalTopics.flatMap(topic => topic.keys.map(entry => entry.key)))
  const locked = lockedSwitches(model.plugins)
  const more = model.settings
    .filter(setting => setting.plugin === generalPlugin && !named.has(setting.key) && !locked.has(setting.key))
    .map(setting => ({ key: setting.key, label: SettingsGroups.labelOf(setting.key) }))
  const topics = more.length === 0 ? generalTopics : [...generalTopics, { title: 'More', keys: more }]
  return topics.flatMap(topic => {
    const rows = topic.keys.flatMap(entry => {
      const info = byKey.get(entry.key)
      const setting = settingOf.get(entry.key)
      if (info === undefined || setting === undefined) return []
      return [entry.key === 'web.theme' ? appearanceView(h, model, info, setting) : rowView(h, model, info, setting, entry)]
    })
    if (rows.length === 0) return []
    const id = `general-${topic.title.toLowerCase()}`
    return [
      h.section
        .key(id)
        .class(styles.topic)
        .attr('data-general-topic', topic.title)
        .attr('aria-labelledby', id)
        .children(h.h3.class(styles.topicTitle).attr('id', id).children(topic.title), h.ul.class(styles.list).children(rows)),
    ]
  })
})

export const ConfigNoDeps = ConfigDef.make({
  init: $ =>
    $.set({
      plugins: [],
      outside: [],
      version: null,
      sources: {},
      settings: [],
      themes: ThemeCards.of([]),
      expanded: [],
      drafts: {},
      errors: {},
      pending: {},
      notice: '',
      undo: null,
      exported: '',
      importText: '',
      preview: null,
      error: '',
      registry: 0,
    }).run(LoadConfig.make()),
  update: {
    Loaded: ($, { plugins, settings, themes, version }) => {
      // A plugin the registry does not list keeps the rows `plugins.info` gave it; one asked for is read once.
      const listed = new Set(plugins.map(plugin => plugin.id))
      const outside = $.model.outside.filter(id => !listed.has(id))
      const asked = $.props.plugin
      // A declared source is read once per form; until it answers its lists stay free text.
      const unasked = unaskedSources(plugins, $.model.sources)
      const next = $.evolve({
        plugins: [...plugins, ...$.model.plugins.filter(plugin => outside.includes(plugin.id))],
        outside,
        sources: { ...$.model.sources, ...Object.fromEntries([...unasked.keys()].map(key => [key, null])) },
        version: version ?? $.model.version,
        settings: [...settings, ...$.model.settings.filter(setting => outside.includes(setting.plugin))],
        themes,
        error: '',
        // The theme the page painted stays shown until a read has it: a read that left before its save is not the answer.
        pending: Object.fromEntries(
          Object.entries($.model.pending).filter(
            ([key, value]) =>
              $.model.errors[key] !== undefined ||
              // An outside plugin's edit stays shown until `plugins.info` reads it back.
              outside.some(id => key.startsWith(`${id}.`)) ||
              (key === themeKey && JSON.stringify(value) !== JSON.stringify(settings.find(setting => setting.key === key)?.value ?? null)),
          ),
        ),
      })
      const reads = [...unasked.values()].map(source => LoadSource.make({ source }))
      return next.run(...(asked === '' || listed.has(asked) || outside.includes(asked) ? reads : [...reads, LoadOutside.make({ id: asked })]))
    },
    LoadedSource: ($, { key, items }) => $.evolve({ sources: { ...$.model.sources, [key]: items } }),
    LoadedOutside: ($, { plugin, settings }) =>
      $.model.plugins.some(entry => entry.id === plugin.id && !$.model.outside.includes(plugin.id))
        ? $
        : $.evolve({
            plugins: [...$.model.plugins.filter(entry => entry.id !== plugin.id), plugin],
            outside: [...$.model.outside.filter(id => id !== plugin.id), plugin.id],
            settings: [...$.model.settings.filter(setting => setting.plugin !== plugin.id), ...settings],
            pending: Object.fromEntries(Object.entries($.model.pending).filter(([key]) => $.model.errors[key] !== undefined)),
          }),
    ToggledGroup: ($, { plugin }) =>
      $.evolve({
        expanded: $.model.expanded.includes(plugin) ? $.model.expanded.filter(id => id !== plugin) : [...$.model.expanded, plugin],
      }),
    Drafted: ($, { key, value }) => $.evolve({ drafts: { ...$.model.drafts, [key]: value } }),
    Committed: ($, { key, value }) => step($, commitAt($.model, key, [], value)),
    EditedAt: ($, { key, path, text }) => $.evolve({ drafts: { ...$.model.drafts, [draftKey(key, path)]: text } }),
    CommittedAt: ($, { key, path, text }) => step($, commitAt($.model, key, path, text)),
    SetAt: ($, { key, path, value }) => step($, setAt($.model, key, path, value)),
    // A whole setting's Default is its Reset: the value leaves the config file.
    UnsetAt: ($, { key, path }) => (path.length === 0 ? reset($, key) : step($, unsetAt($.model, key, path))),
    Reset: ($, { key }) => reset($, key),
    Undid: $ => {
      const undo = $.model.undo
      if (undo === null) return $
      return $.evolve({ undo: null, pending: withoutKey($.model.pending, undo.key), errors: withoutKey($.model.errors, undo.key) }).run(
        writeOf($.model, undo.key, undo.value),
      )
    },
    Saved: ($, { key, notice }) =>
      $.evolve({
        notice,
        drafts: withoutPrefix(withoutKey($.model.drafts, key), `${key}::`),
        errors: withoutKey($.model.errors, key),
      }).run(LoadConfig.make(), ...$.model.outside.map(id => LoadOutside.make({ id }))),
    Refused: ($, { key, message }) =>
      // A value that was not saved cannot sit under the notice of one that was: the form keeps only what is still true.
      $.evolve({ notice: '', undo: null, errors: { ...$.model.errors, [key]: refusalSentence(message) } }),
    Export: $ => $.run(ExportConfig.make()),
    Exported: ($, { text }) => $.evolve({ exported: text, error: '' }),
    ImportTyped: ($, { value }) => $.evolve({ importText: value, preview: null }),
    Preview: $ => $.run(ImportConfig.make({ text: $.model.importText, apply: false })),
    Previewed: ($, { result }) => $.evolve({ preview: result, error: '' }).run(...(result.applied ? [LoadConfig.make()] : [])),
    Apply: $ => $.run(ImportConfig.make({ text: $.model.importText, apply: true })),
    Changed: $ => $.run(LoadConfig.make()),
    RegistryChanged: ($, { version }) => $.evolve({ registry: version }),
    // Shown as chosen at once; the page's theme command paints it and saves it, and the next read confirms it.
    ChoseTheme: ($, { _tag, ...asked }) =>
      $.evolve({ pending: { ...$.model.pending, [themeKey]: themeAfter($.model, asked) } }).emit(ConfigEvents.ThemeChose(asked)),
    Failed: ($, { message }) => $.evolve({ error: message }),
  },
  subscriptions: () => [
    // Another client's write (the CLI over the transport, an agent) reloads the page's view of the settings.
    Subscription.make(
      'configChanges',
      Stream.unwrap(KernelClient.use(client => Effect.succeed(client.stream(configChanges, {})))).pipe(
        Stream.map(() => ConfigMessage.Changed()),
        Stream.catch(() => Stream.empty),
      ),
    ),
    Subscription.make('registry', registryVersions.pipe(Stream.map(version => ConfigMessage.RegistryChanged({ version })))),
  ],
  view: (h, model) => {
    const props = h.props
    const locked = lockedSwitches(model.plugins)
    const byKey = new Map(model.plugins.flatMap(plugin => plugin.settings).map(info => [info.key, info] as const))
    const visible = model.settings.filter(setting => !locked.has(setting.key) && matches(props, setting, byKey.get(setting.key)))
    const groups = model.plugins
      .map(plugin => ({ plugin, rows: visible.filter(setting => setting.plugin === plugin.id) }))
      .filter(group => group.rows.length > 0)
    const rows = (group: (typeof groups)[number]) =>
      h.ul.class(styles.list).children(
        group.rows.flatMap(setting => {
          const info = byKey.get(setting.key)
          return info === undefined ? [] : [rowView(h, model, info, setting)]
        }),
      )
    // One plugin's form sits under its section's own title: its rows, with no group head, count or export.
    if (props.plugin !== '')
      return h.section
        .attr('id', `config-${props.plugin}`)
        .attr('data-config-plugin', props.plugin)
        .class(settingsPanel)
        .children(
          noticeView(h, model),
          groups.map(rows),
          model.error === '' ? [] : h.p.attr('id', 'config-error').class(inlineError).attr('role', 'alert').children(model.error),
        )
    const searching = props.query !== '' || props.modifiedOnly
    // General opens on the web UI's own settings; every plugin's follow under one heading, each group folded.
    const grouped = searching ? groups : groups.filter(group => group.plugin.id !== generalPlugin)
    return h.section
      .attr('id', 'config')
      .class(settingsPanel)
      .children(
        h.p
          .attr('id', 'config-count')
          .class(settingsNote)
          .attr('aria-live', 'polite')
          .attr('aria-busy', String(model.settings.length === 0 && model.error === ''))
          // General names no count once read (DSH's General); the search results say how many matched.
          .attr('hidden', model.settings.length > 0 && !searching ? '' : undefined)
          .children(model.settings.length === 0 ? 'Reading settings…' : searching ? `${visible.length} of ${model.settings.length} settings` : ''),
        searching || model.version === null ? [] : aboutView(h, model.version),
        searching ? [] : generalView(h, model, byKey),
        searching || grouped.length === 0 ? [] : h.h3.class(styles.topicTitle).attr('id', 'config-every').children('Plugins and runtime'),
        noticeView(h, model),
        grouped.map(group => {
          // A plugin that is off (VS Code's disabled extension in a settings search): its name, Off and Enable, its
          // settings folded until asked for, since none of them applies while it is off.
          const off = model.settings.some(setting => setting.key === `${group.plugin.id}.enabled` && setting.value === false)
          const folds = !searching || off
          // A group draws its rows once somebody opens it, or while a search or the Modified switch asks for what matches.
          const open = (searching && !off) || model.expanded.includes(group.plugin.id)
          const head = h.div.class(styles.groupText).children(
            h.div.class(styles.groupHeadRow).children(
              h.span
                .class(styles.groupTitle)
                .attr('id', `config-group-${group.plugin.id}-title`)
                .children(group.plugin.title ?? group.plugin.id),
              h.span
                .class(styles.groupCount)
                .attr('id', `config-group-${group.plugin.id}-count`)
                .children(TextKit.plural({ count: group.rows.length, one: 'setting' })),
            ),
            group.plugin.description === ''
              ? []
              : h.span
                  .class(styles.groupDescription)
                  .attr('data-tip', group.plugin.description)
                  .children(...descriptionNodes(h, group.plugin.description)),
          )
          return h.section
            .key(group.plugin.id)
            .class(styles.group)
            .attr('data-plugin', group.plugin.id)
            .children(
              // A search shows every match open, so there is nothing to fold; otherwise the whole head is the toggle.
              !folds
                ? h.h3.class(styles.groupHead).children(head)
                : h.h3.class(styles.groupHead).children(
                    h.button
                      .attr('type', 'button')
                      .attr('id', `config-group-${group.plugin.id}`)
                      .attr('aria-expanded', String(open))
                      // The press shows the rows, so the count beside the title is part of what it is called.
                      .attr('aria-labelledby', `config-group-${group.plugin.id}-title config-group-${group.plugin.id}-count`)
                      .class(styles.groupButton)
                      .on('click', () => ConfigMessage.ToggledGroup({ plugin: group.plugin.id }))
                      .children(h.span.class(classes(iconMasks.chevron, styles.groupChevron)).attr('aria-hidden', 'true'), head),
                  ),
              searching && off
                ? h.div.class(styles.offRow).children(
                    h.span.class(styles.source).attr('data-plugin-off', group.plugin.id).children('Off'),
                    h.button
                      .attr('type', 'button')
                      .attr('id', `config-enable-${group.plugin.id}`)
                      .class(buttonClasses.secondarySm)
                      .attr('aria-label', `Enable ${group.plugin.title ?? group.plugin.id}`)
                      .on('click', () => ConfigMessage.SetAt({ key: `${group.plugin.id}.enabled`, path: [], value: true }))
                      .children('Enable'),
                  )
                : [],
              open ? rows(group) : [],
            )
        }),
        groups.length === 0 && model.settings.length > 0
          ? h.p
              .attr('id', 'config-empty')
              .class(settingsNote)
              .children(props.modifiedOnly && props.query.trim() === '' ? 'Nothing differs from the defaults.' : 'No setting matches.')
          : [],
        searching ? [] : h.h3.class(styles.topicTitle).children('Export and import'),
        searching ? [] : portableView(h, model),
        model.error === '' ? h.p.attr('id', 'config-error') : h.p.attr('id', 'config-error').class(inlineError).attr('role', 'alert').children(model.error),
      )
  },
})

/** Settings › General on Effect UI: its Commands read and write through the page's connection, provided by the island at mount. */
export const Config = ConfigNoDeps.pipe(
  Component.provide([
    LoadConfig.layer,
    SetConfigValue.layer,
    UnsetConfigValue.layer,
    ExportConfig.layer,
    ImportConfig.layer,
    LoadOutside.layer,
    ConfigureOutside.layer,
    LoadSource.layer,
  ]),
)

import { configExport, configGet, configImport, configSchema, configSet, configUnset, type EffectiveSetting, type SettingInfo } from '@maocode/config/contracts'
import { Effect, Option, Schema } from 'effect'
import { Command, type Update } from 'foldkit'
import type { HtmlBuilder } from 'foldkit/html'
import { defineView } from 'foldkit/submodel'
import type { Bundle } from 'foldkit-bundle'
import { Button } from 'foldkit-mixins-ui'
import { inlineError, settingsNote, settingsPanel } from '../design/common.ts'
import { css } from '../design/css.ts'
import { describeError } from '../errors.ts'
import { KernelClient } from '../kernel-client.ts'
import { Message, type Model } from './config.ts'
import { ButtonStyles } from '../ui/button.ts'
import { fieldId, shapeControl } from './setting-fields.ts'
import { type Shape, SettingShape } from './setting-shape.ts'

const { applyAt, invalidText, isWide, omitIn, parseText, problemOf, at: shapeAt, of: shapeOf } = SettingShape

const savedNotice = (result: { readonly key: string; readonly restartRequired: boolean; readonly note: string | null }) =>
  [`Saved ${result.key}.`, result.restartRequired ? 'Applies after a restart.' : '', result.note ?? ''].filter(part => part !== '').join(' ')

const Load = Command.define('LoadConfig', {
  messages: [Message.Loaded, Message.Failed],
  execute: KernelClient.use(client => Effect.all([client.invoke(configSchema, {}), client.invoke(configGet, {})], { concurrency: 'unbounded' })).pipe(
    Effect.map(([schema, values]) => Message.Loaded({ plugins: schema.plugins, settings: values.settings })),
    Effect.catch(error => Effect.succeed(Message.Failed({ message: describeError(error) }))),
  ),
})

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
const applyRoot = (model: Model, key: string, root: Schema.Json): Update.Return<Model, Message, KernelClient> => {
  const info = infoOf(model, key)
  if (info === undefined) return { model }
  const drafts = withoutPrefix(model.drafts, `${key}::`)
  const problem = problemOf(shapeFor(info), root)
  if (problem !== undefined) return { model: { ...model, drafts, pending: { ...model.pending, [key]: root }, errors: { ...model.errors, [key]: problem } } }
  return {
    model: { ...model, drafts, pending: { ...model.pending, [key]: root }, errors: withoutKey(model.errors, key) },
    commands: [SetValue({ key, value: root })],
  }
}

/**
 * Replaces the value at `path` inside a setting and saves the whole setting, unless its shape refuses it: then the
 * edit stays on screen with what to enter instead, and nothing is sent. A `$on` last segment is a value that may be
 * off (`null`) switched on (its default) or off.
 */
const setAt = (model: Model, key: string, path: ReadonlyArray<string>, value: Schema.Json): Update.Return<Model, Message, KernelClient> => {
  const info = infoOf(model, key)
  const setting = model.settings.find(entry => entry.key === key)
  if (info === undefined || setting === undefined) return { model }
  const root = applyAt({ shape: shapeFor(info), root: model.pending[key] ?? setting.value, path, value, rootDefault: setting.default })
  return applyRoot(model, key, root)
}

/** Takes the value at `path` back out (an optional field's `(default)` entry) and saves the whole setting. */
const unsetAt = (model: Model, key: string, path: ReadonlyArray<string>): Update.Return<Model, Message, KernelClient> => {
  const setting = model.settings.find(entry => entry.key === key)
  if (setting === undefined || infoOf(model, key) === undefined) return { model }
  return applyRoot(model, key, omitIn(model.pending[key] ?? setting.value, path))
}

const commitAt = (model: Model, key: string, path: ReadonlyArray<string>, text: string): Update.Return<Model, Message, KernelClient> => {
  const info = infoOf(model, key)
  const setting = model.settings.find(entry => entry.key === key)
  if (info === undefined || setting === undefined) return { model }
  const shape = shapeAt(shapeFor(info), path, model.pending[key] ?? setting.value)
  if (shape === undefined) return { model }
  return Option.match(parseText(shape, text), {
    onNone: () => ({
      model: {
        ...model,
        drafts: { ...model.drafts, [draftKey(key, path)]: text },
        errors: { ...model.errors, [key]: invalidText(shape, path) },
      },
    }),
    onSome: value => setAt(model, key, path, value),
  })
}

const update = (model: Model, message: Message) =>
  Message.match<Update.Return<Model, Message, KernelClient>>(message, {
    Load: () => ({ model: { ...model, opened: true }, commands: [Load()] }),
    Loaded: ({ plugins, settings }) => ({
      // A refused edit stays on screen until it is fixed; every other key shows what was read.
      model: {
        ...model,
        plugins,
        settings,
        error: '',
        pending: Object.fromEntries(Object.entries(model.pending).filter(([key]) => model.errors[key] !== undefined)),
      },
    }),
    Typed: ({ value }) => ({ model: { ...model, query: value } }),
    ToggledModified: () => ({ model: { ...model, modifiedOnly: !model.modifiedOnly } }),
    Drafted: ({ key, value }) => ({ model: { ...model, drafts: { ...model.drafts, [key]: value } } }),
    Committed: ({ key, value }) => commitAt(model, key, [], value),
    EditedAt: ({ key, path, text }) => ({ model: { ...model, drafts: { ...model.drafts, [draftKey(key, path)]: text } } }),
    CommittedAt: ({ key, path, text }) => commitAt(model, key, path, text),
    SetAt: ({ key, path, value }) => setAt(model, key, path, value),
    UnsetAt: ({ key, path }) => unsetAt(model, key, path),
    Reset: ({ key }) => ({
      model: { ...model, pending: withoutKey(model.pending, key), drafts: withoutPrefix(model.drafts, `${key}::`), errors: withoutKey(model.errors, key) },
      commands: [UnsetValue({ key })],
    }),
    Saved: ({ key, notice }) => ({
      model: { ...model, notice, drafts: withoutPrefix(withoutKey(model.drafts, key), `${key}::`), errors: withoutKey(model.errors, key) },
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

const ActionStyle = ButtonStyles.secondarySm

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

/** What a deprecated setting says: since when, when it goes away, why, and what to use instead. */
const deprecationText = (deprecation: { readonly since: string; readonly removeAfter?: string; readonly replacement?: string; readonly reason: string }) =>
  [
    `Deprecated since ${deprecation.since}`,
    deprecation.removeAfter === undefined ? '' : `, removed after ${deprecation.removeAfter}`,
    `. ${deprecation.reason}`,
    deprecation.replacement === undefined ? '' : ` Use ${deprecation.replacement} instead.`,
  ].join('')

const rowView = (model: Model, info: SettingInfo, setting: EffectiveSetting, h: HtmlBuilder<Message>) => {
  const shape = shapeFor(info)
  return h.keyed('li')(
    info.key,
    [
      h.Class(styles.row),
      h.DataAttribute('modified', setting.modified ? 'true' : 'false'),
      h.DataAttribute('key', info.key),
      h.DataAttribute('shape', shape.kind === 'nullable' ? `nullable-${shape.inner.kind}` : shape.kind),
      h.DataAttribute('wide', String(isWide(shape))),
      h.DataAttribute('deprecated', String(info.deprecated !== undefined)),
    ],
    [
      h.div(
        [h.Class(styles.text)],
        [
          h.label([h.Class(styles.key), h.For(fieldId(info.key))], [info.key]),
          h.span([], [info.description]),
          ...(info.deprecated === undefined
            ? []
            : [h.span([h.Class(styles.deprecated), h.DataAttribute('setting-deprecated', info.key)], [deprecationText(info.deprecated)])]),
          h.span([h.Class(styles.source)], [sourceText(setting), info.apply === 'restart' ? ' · restart' : ' · live']),
          ...(setting.note === null ? [] : [h.span([h.Class(styles.source)], [setting.note])]),
          ...(model.errors[info.key] === undefined ? [] : [h.span([h.Class(inlineError), h.Role('alert')], [model.errors[info.key] ?? ''])]),
        ],
      ),
      h.div(
        [h.Class(styles.control)],
        [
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
              edited: (path, text) => Message.EditedAt({ key: info.key, path, text }),
              committed: (path, text) => Message.CommittedAt({ key: info.key, path, text }),
              set: (path, value) => Message.SetAt({ key: info.key, path, value }),
              unset: path => Message.UnsetAt({ key: info.key, path }),
            },
          }),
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
}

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

export const body: Bundle.Body<Model, Message, void, never, KernelClient, void> = { update, view }

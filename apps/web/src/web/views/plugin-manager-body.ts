import {
  type FileChange,
  type GenerationChange,
  type PackPlan,
  type PackSummary,
  packsInstall,
  packsList,
  packsPreview,
  packsRemove,
  packsUpdate,
  type PluginDetail,
  type PluginSummary,
  pluginsConfigure,
  pluginsDisable,
  pluginsEnable,
  pluginsInfo,
  pluginsInstall,
  pluginsList,
  pluginsRemove,
} from '@maocode/plugin-manager/contracts'
import { Effect, Option, Schema } from 'effect'
import { Command, type Update } from 'foldkit'
import type { Html, HtmlBuilder } from 'foldkit/html'
import { defineView } from 'foldkit/submodel'
import type { Bundle } from 'foldkit-bundle'
import { Button } from 'foldkit-mixins-ui'
import { classes, inlineError, settingsNote, settingsPanel, truncate } from '../design/common.ts'
import { css } from '../design/css.ts'
import { describeError } from '../errors.ts'
import { icon } from '../icons.ts'
import { KernelClient } from '../kernel-client.ts'
import { Message, type Model } from './plugin-manager.ts'
import { ButtonStyles } from '../ui/button.ts'
import { shapeControl } from './setting-fields.ts'
import { type Shape, SettingShape } from './setting-shape.ts'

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

/** A plugin's config as the shared controls read it, cached per info sheet: the Schema does not change while it is open. */
const shapes = new WeakMap<PluginDetail, Shape>()

const formShape = (detail: PluginDetail): Shape => {
  const known = shapes.get(detail)
  if (known !== undefined) return known
  const shape = SettingShape.of(detail.configSchema ?? {})
  shapes.set(detail, shape)
  return shape
}

/** The config the form shows: the last edit until it is saved, else what the plugin runs with. */
const formRoot = (model: Model, detail: PluginDetail): Schema.Json => model.pending ?? detail.config ?? {}

/** A top-level field the plugin may leave out, so an empty value means its default. */
const optionalField = (shape: Shape, name: string): boolean => shape.kind === 'object' && shape.fields.some(field => field.name === name && !field.required)

/** The config a save sends: the Schema's own fields, in its order, without an optional field left empty. */
const savedConfig = (shape: Shape, root: Schema.Json): Schema.Json => {
  if (shape.kind !== 'object') return root
  return Object.fromEntries(
    shape.fields.flatMap(field => {
      const entry = SettingShape.recordEntries(root).find(([name]) => name === field.name)?.[1]
      if (entry === undefined || entry === null) return []
      return field.required || entry !== '' ? [[field.name, entry] as const] : []
    }),
  )
}

const withoutField = (errors: Readonly<Record<string, string>>, name: string) => Object.fromEntries(Object.entries(errors).filter(([field]) => field !== name))

const editedConfig = (model: Model, path: ReadonlyArray<string>, pending: Schema.Json): Update.Return<Model, Message, KernelClient> => ({
  model: { ...model, pending, drafts: {}, fieldErrors: withoutField(model.fieldErrors, path[0] ?? '') },
})

const setAt = (model: Model, path: ReadonlyArray<string>, value: Schema.Json): Update.Return<Model, Message, KernelClient> => {
  if (model.detail === null) return { model }
  const root = SettingShape.applyAt({ shape: formShape(model.detail), root: formRoot(model, model.detail), path, value })
  return editedConfig(model, path, root)
}

const unsetAt = (model: Model, path: ReadonlyArray<string>): Update.Return<Model, Message, KernelClient> => {
  if (model.detail === null) return { model }
  return editedConfig(model, path, SettingShape.omitIn(formRoot(model, model.detail), path))
}

const committedAt = (model: Model, path: ReadonlyArray<string>, text: string): Update.Return<Model, Message, KernelClient> => {
  if (model.detail === null) return { model }
  const shape = formShape(model.detail)
  const name = path[0] ?? ''
  if (text.trim() === '' && path.length === 1 && optionalField(shape, name)) return unsetAt(model, path)
  const at = SettingShape.at(shape, path, formRoot(model, model.detail))
  if (at === undefined) return { model }
  return Option.match(SettingShape.parseText(at, text), {
    onNone: () => ({
      model: {
        ...model,
        drafts: { ...model.drafts, [path.join('/')]: text },
        fieldErrors: { ...model.fieldErrors, [name]: SettingShape.invalidText(at, path) },
      },
    }),
    onSome: value => setAt(model, path, value),
  })
}

const update = (model: Model, message: Message) =>
  Message.match<Update.Return<Model, Message, KernelClient>>(message, {
    Load: () => ({ model: { ...model, opened: true }, commands: [LoadAll()] }),
    Loaded: ({ plugins, packs }) => ({ model: { ...model, plugins, packs, busy: false } }),
    Typed: ({ value }) => ({ model: { ...model, query: value } }),
    Toggled: ({ id, enabled }) => ({ model: { ...model, busy: true, error: '' }, commands: [SetEnabled({ id, enabled, open: model.selected })] }),
    Opened: ({ id }) => ({
      model: { ...model, selected: id, detail: null, pending: null, drafts: {}, fieldErrors: {}, confirming: '', error: '' },
      commands: [LoadDetail({ id })],
    }),
    ReceivedDetail: ({ detail }) => ({ model: model.selected === detail.id ? { ...model, detail, busy: false } : model }),
    Closed: () => ({ model: { ...model, selected: '', detail: null, pending: null, drafts: {}, fieldErrors: {}, confirming: '' } }),
    EditedAt: ({ path, text }) => ({ model: { ...model, drafts: { ...model.drafts, [path.join('/')]: text } } }),
    CommittedAt: ({ path, text }) => committedAt(model, path, text),
    SetAt: ({ path, value }) => setAt(model, path, value),
    UnsetAt: ({ path }) => unsetAt(model, path),
    SavedConfig: () => {
      if (model.detail === null) return { model }
      const shape = formShape(model.detail)
      const config = savedConfig(shape, formRoot(model, model.detail))
      const issue = SettingShape.issueOf(shape, config)
      if (issue !== undefined) return { model: { ...model, fieldErrors: { ...model.fieldErrors, [issue.path[0] ?? '']: issue.message } } }
      return { model: { ...model, busy: true, fieldErrors: {}, error: '' }, commands: [Configure({ id: model.detail.id, config })] }
    },
    ResetConfig: () =>
      model.detail === null
        ? { model }
        : { model: { ...model, busy: true, pending: null, drafts: {}, fieldErrors: {} }, commands: [Configure({ id: model.detail.id, config: null })] },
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
          pending: null,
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
  'settings-only': css.class(dotBase, { backgroundColor: 'border-strong' }),
  disabled: css.class(dotBase, { backgroundColor: 'border-strong' }),
  failed: css.class(dotBase, { backgroundColor: 'danger' }),
  pending: css.class(dotBase, { backgroundColor: 'warning' }),
}

const stepMarks = {
  done: css.class({ color: 'success-ink' }),
  todo: css.class({ color: 'fg-muted' }),
  unavailable: css.class({ color: 'fg-subtle' }),
  skipped: css.class({ color: 'fg-subtle' }),
}

const styles = {
  toolbar: css.class({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }),
  search: css.class(fieldBase, { flex: 1, width: 'auto', minWidth: '160px' }),
  field: css.class(fieldBase),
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

const ActionStyle = ButtonStyles.secondarySm
const PrimaryStyle = ButtonStyles.primarySm
const BackStyle = ButtonStyles.iconSm

const statusWords: Readonly<Record<PluginSummary['status'], string>> = {
  enabled: 'On',
  'settings-only': 'Settings only',
  disabled: 'Off',
  failed: 'Failed',
  pending: 'Pending',
}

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
                    statusWords[plugin.status],
                    plugin.missing.length > 0 ? `needs ${plugin.missing.map(each => each.id).join(', ')}` : '',
                    plugin.status === 'failed' ? (plugin.diagnostics[0] ?? 'not serving') : '',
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
        `${model.plugins.filter(plugin => plugin.status === 'enabled' || plugin.status === 'settings-only').length} of ${model.plugins.length} enabled${visible.length === model.plugins.length ? '' : ` · ${visible.length} shown`}`,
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

const pluginFieldId = (path: ReadonlyArray<string>) => `plugin-config-${path.join('--').replace(/[^A-Za-z0-9_-]/g, '-')}`

const configView = (model: Model, detail: PluginDetail, h: HtmlBuilder<Message>): ReadonlyArray<Html> => {
  const shape = formShape(detail)
  if (shape.kind !== 'object') return []
  const root = formRoot(model, detail)
  return [
    h.section(
      [h.Id('plugin-config'), h.Class(styles.section)],
      [
        h.h3([h.Class(styles.sectionTitle)], ['Configuration']),
        h.div(
          [h.Class(styles.form)],
          shape.fields.map(field =>
            h.div(
              [h.Class(styles.formRow), h.DataAttribute('field', field.name)],
              [
                h.label([h.Class(styles.label), h.For(pluginFieldId([field.name]))], [field.name]),
                shapeControl({
                  h,
                  shape: field.shape,
                  root,
                  path: [field.name],
                  key: detail.id,
                  label: field.name,
                  invalid: model.fieldErrors[field.name] !== undefined,
                  optional: !field.required,
                  idOf: pluginFieldId,
                  draftOf: path => model.drafts[path.join('/')],
                  events: {
                    edited: (path, text) => Message.EditedAt({ path, text }),
                    committed: (path, text) => Message.CommittedAt({ path, text }),
                    set: (path, value) => Message.SetAt({ path, value }),
                    unset: path => Message.UnsetAt({ path }),
                  },
                }),
                ...(field.description === '' ? [] : [h.span([h.Class(styles.meta)], [field.description])]),
                ...(model.fieldErrors[field.name] === undefined
                  ? []
                  : [h.span([h.Class(inlineError), h.Role('alert')], [model.fieldErrors[field.name] ?? ''])]),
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
    ...(detail.calls.length === 0 ? [] : [['Calls', detail.calls.join(', ')] as const]),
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
          facts.flatMap(([term, value]) => [
            h.dt([], [term]),
            h.dd([h.Class(term === 'Exposes' || term === 'Calls' || term === 'Integrity' ? styles.mono : '')], [value]),
          ]),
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

export const body: Bundle.Body<Model, Message, void, never, KernelClient, void> = { update, view }

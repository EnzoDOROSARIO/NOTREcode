import { describe, it } from '@effect/vitest'
import type { EffectiveSetting, SettingInfo } from '@maocode/config/contracts'
import type { PluginDetail } from '@maocode/plugin-manager/contracts'
import { Effect, Schema } from 'effect'
import { Command } from 'foldkit'
import { Scene } from 'foldkit/test'
import { body as configBody } from '../src/web/views/config-body.ts'
import { Message as ConfigMessage, type Model as ConfigModel } from '../src/web/views/config.ts'
import { body as managerBody } from '../src/web/views/plugin-manager-body.ts'
import { Message as ManagerMessage, type Model as ManagerModel } from '../src/web/views/plugin-manager.ts'

/** The JSON Schema `config.schema` sends for an Effect Schema (the registry uses `toJsonSchemaDocument(...).schema`). */
const jsonOf = (schema: Schema.Top): Schema.Json =>
  Schema.decodeUnknownSync(Schema.Json)(JSON.parse(JSON.stringify(Schema.toJsonSchemaDocument(schema).schema)))

const setValue = Command.define('SetConfigValue', {
  args: { key: Schema.String, value: Schema.Json },
  messages: [ConfigMessage.Saved, ConfigMessage.Refused],
  execute: () => Effect.die('scene'),
})
const configure = Command.define('ConfigurePlugin', {
  args: { id: Schema.String, config: Schema.NullOr(Schema.Json) },
  messages: [ManagerMessage.Changed, ManagerMessage.Refused, ManagerMessage.Failed],
  execute: () => Effect.die('scene'),
})

const info = (fields: Omit<Partial<SettingInfo>, 'key' | 'jsonSchema'> & { readonly key: string; readonly jsonSchema: Schema.Json }): SettingInfo => ({
  plugin: 'x',
  description: '',
  path: [fields.key],
  scopes: ['installation'],
  apply: 'live',
  secret: false,
  hasDefault: true,
  default: null,
  env: null,
  ...fields,
  jsonSchema: Schema.decodeUnknownSync(Schema.Record(Schema.String, Schema.Json))(fields.jsonSchema),
})

const setting = (fields: Omit<Partial<EffectiveSetting>, 'key' | 'value'> & { readonly key: string; readonly value: Schema.Json }): EffectiveSetting => ({
  plugin: 'x',
  source: 'default',
  default: null,
  hasDefault: true,
  modified: false,
  layers: [],
  apply: 'live',
  scopes: ['installation'],
  secret: false,
  description: '',
  note: null,
  ...fields,
})

const configModel = (given: { readonly infos: ReadonlyArray<SettingInfo>; readonly values: ReadonlyArray<EffectiveSetting> }): ConfigModel => ({
  opened: true,
  plugins: [{ id: 'x', description: '', settings: given.infos }],
  settings: given.values,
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
})

const configView = configBody.view
if (configView === undefined) throw new Error('config-body.ts has no view')

const managerView = managerBody.view
if (managerView === undefined) throw new Error('plugin-manager-body.ts has no view')

const scene = (given: ConfigModel, ...steps: ReadonlyArray<Scene.SceneStep<ConfigModel, ConfigMessage, undefined>>) =>
  Scene.scene({ update: configBody.update, view: configView }, Scene.given(given), ...steps)

const managerScene = (given: ManagerModel, ...steps: ReadonlyArray<Scene.SceneStep<ManagerModel, ManagerMessage, undefined>>) =>
  Scene.scene({ update: managerBody.update, view: managerView }, Scene.given(given), ...steps)

/** A refused write leaves the message on screen and sends nothing else: the scene needs no further resolution. */
const refuseWrite = (key: string) => Scene.Command.resolve(setValue, ConfigMessage.Refused({ key, message: 'scene' }))

const plugin = (configSchema: Schema.Json, config: Schema.Json | null): PluginDetail => ({
  id: 'greeter',
  name: 'Greeter',
  description: 'Greets people.',
  kind: 'installed',
  status: 'enabled',
  version: '1.0.0',
  source: '/tmp/greeter',
  exposes: ['greet.say'],
  calls: [],
  permissions: [],
  missing: [],
  placement: 'local',
  configurable: true,
  onboarding: 1,
  diagnostics: [],
  config,
  configSchema,
  settings: { installation: { enabled: null, config: null }, project: null },
  requires: [],
  lock: null,
  steps: [],
})

const managerModel = (detail: PluginDetail, fields: Partial<ManagerModel> = {}): ManagerModel => ({
  opened: true,
  plugins: [],
  packs: [],
  query: '',
  selected: detail.id,
  detail,
  drafts: {},
  fieldErrors: {},
  pending: null,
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
  ...fields,
})

const providerSchema = jsonOf(
  Schema.Union([Schema.Struct({ id: Schema.Literal('brave'), key: Schema.String }), Schema.Struct({ id: Schema.Literal('searxng'), url: Schema.String })]),
)

const greeterSchema = jsonOf(
  Schema.Struct({
    greeting: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1))),
    loud: Schema.optionalKey(Schema.Boolean),
    times: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3 }))),
    mode: Schema.optionalKey(Schema.Literals(['short', 'long'])),
    accounts: Schema.optionalKey(Schema.Array(Schema.Struct({ id: Schema.String }))),
  }),
)

describe('web: Settings draws one typed control per setting shape (Scene)', () => {
  it('a list of objects gets a fieldset per row, Add and Remove, no JSON textarea', () => {
    scene(
      configModel({
        infos: [info({ key: 'x.columns', jsonSchema: jsonOf(Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String }))) })],
        values: [setting({ key: 'x.columns', value: [{ id: 'todo', name: 'Todo' }] })],
      }),
      Scene.expect(Scene.selector('[data-key="x.columns"] fieldset')).toExist(),
      Scene.expect(Scene.selector('[data-key="x.columns"] textarea')).toBeAbsent(),
      Scene.click(Scene.within(Scene.selector('[data-key="x.columns"]'), Scene.role('button', { name: 'Add' }))),
      Scene.Command.expectExact(
        setValue({
          key: 'x.columns',
          value: [
            { id: 'todo', name: 'Todo' },
            { id: '', name: '' },
          ],
        }),
      ),
      refuseWrite('x.columns'),
    )
  })

  it('a tagged union picks its kind, draws only that kind and starts the new one from its defaults', () => {
    scene(
      configModel({
        infos: [info({ key: 'x.provider', jsonSchema: providerSchema })],
        values: [setting({ key: 'x.provider', value: { id: 'brave', key: 'secret:BRAVE' } })],
      }),
      Scene.expect(Scene.label('x.provider kind')).toHaveValue('brave'),
      Scene.expect(Scene.label('x.provider id')).toBeAbsent(),
      Scene.change(Scene.label('x.provider kind'), 'searxng'),
      Scene.Command.expectExact(setValue({ key: 'x.provider', value: { id: 'searxng', url: '' } })),
      refuseWrite('x.provider'),
    )
  })

  it('an optional choice keeps a (default) entry that takes the value back out', () => {
    scene(
      configModel({
        infos: [info({ key: 'x.prefs', jsonSchema: jsonOf(Schema.Struct({ mode: Schema.optionalKey(Schema.Literals(['short', 'long'])) })) })],
        values: [setting({ key: 'x.prefs', value: { mode: 'long' } })],
      }),
      Scene.expect(Scene.label('x.prefs mode')).toHaveValue('long'),
      Scene.change(Scene.label('x.prefs mode'), ''),
      Scene.Command.expectExact(setValue({ key: 'x.prefs', value: {} })),
      refuseWrite('x.prefs'),
    )
  })

  it('a deprecated setting says since when, what replaces it and why', () => {
    scene(
      configModel({
        infos: [
          info({
            key: 'x.poll',
            jsonSchema: jsonOf(Schema.Int),
            deprecated: { since: '2026-11-01', removeAfter: '2027-03-01', replacement: 'runs.leaseMillis', reason: 'Leases replaced polling.' },
          }),
        ],
        values: [setting({ key: 'x.poll', value: 1000 })],
      }),
      Scene.expect(Scene.selector('[data-setting-deprecated="x.poll"]')).toContainText(
        'Deprecated since 2026-11-01, removed after 2027-03-01. Leases replaced polling. Use runs.leaseMillis instead.',
      ),
    )
  })
})

describe('web: the plugin manager draws the same controls as Settings (Scene)', () => {
  it('draws a switch, a bounded number and a list of objects from the config Schema', () => {
    managerScene(
      managerModel(plugin(greeterSchema, null)),
      Scene.expect(Scene.selector('#plugin-config-loud')).toHaveAttr('role', 'switch'),
      Scene.expect(Scene.selector('#plugin-config-times')).toHaveAttr('min', '1'),
      Scene.expect(Scene.selector('#plugin-config-times')).toHaveAttr('max', '3'),
      Scene.expect(Scene.within(Scene.selector('#plugin-config [data-field="accounts"]'), Scene.role('button', { name: 'Add' }))).toExist(),
      Scene.expect(Scene.selector('#plugin-config [data-field="accounts"] textarea')).toBeAbsent(),
    )
  })

  it('refuses a value outside its bounds under the field, before sending anything', () => {
    managerScene(
      managerModel(plugin(greeterSchema, null)),
      Scene.change(Scene.selector('#plugin-config-times'), '9'),
      Scene.click(Scene.selector('#plugin-config-save')),
      Scene.Command.expectNone(),
      Scene.expect(Scene.selector('#plugin-config [data-field="times"] [role="alert"]')).toContainText('from 1 to 3'),
    )
  })

  it('saves the edited value the form built', () => {
    managerScene(
      managerModel(plugin(greeterSchema, { greeting: 'hi', times: 2 })),
      Scene.change(Scene.selector('#plugin-config-times'), '2'),
      Scene.click(Scene.selector('#plugin-config-loud')),
      Scene.change(Scene.selector('#plugin-config-greeting'), 'hey'),
      Scene.click(Scene.selector('#plugin-config-save')),
      Scene.Command.expectExact(configure({ id: 'greeter', config: { greeting: 'hey', loud: true, times: 2 } })),
      Scene.Command.resolve(configure, ManagerMessage.Failed({ message: 'scene' })),
    )
  })

  it('leaves an emptied optional field out of the saved config', () => {
    managerScene(
      managerModel(plugin(greeterSchema, { greeting: 'hi', times: 2 })),
      Scene.change(Scene.selector('#plugin-config-times'), ''),
      Scene.click(Scene.selector('#plugin-config-save')),
      Scene.Command.expectExact(configure({ id: 'greeter', config: { greeting: 'hi' } })),
      Scene.Command.resolve(configure, ManagerMessage.Failed({ message: 'scene' })),
    )
  })

  it('an optional choice keeps a (default) entry that drops the value from the saved config', () => {
    managerScene(
      managerModel(plugin(greeterSchema, { mode: 'short' })),
      Scene.change(Scene.selector('#plugin-config-mode'), ''),
      Scene.click(Scene.selector('#plugin-config-save')),
      Scene.Command.expectExact(configure({ id: 'greeter', config: {} })),
      Scene.Command.resolve(configure, ManagerMessage.Failed({ message: 'scene' })),
    )
  })
})

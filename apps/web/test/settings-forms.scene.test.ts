import { describe, it } from '@effect/vitest'
import type { PluginDetail } from '@maocode/plugin-manager/contracts'
import { Effect, Schema } from 'effect'
import { Command } from 'foldkit'
import { Scene } from 'foldkit/test'
import { body as managerBody } from '../src/web/views/plugin-manager-body.ts'
import { Message as ManagerMessage, type Model as ManagerModel } from '../src/web/views/plugin-manager.ts'

/** The JSON Schema `config.schema` sends for an Effect Schema (the registry uses `toJsonSchemaDocument(...).schema`). */
const jsonOf = (schema: Schema.Top): Schema.Json =>
  Schema.decodeUnknownSync(Schema.Json)(JSON.parse(JSON.stringify(Schema.toJsonSchemaDocument(schema).schema)))

const configure = Command.define('ConfigurePlugin', {
  args: { id: Schema.String, config: Schema.NullOr(Schema.Json) },
  messages: [ManagerMessage.Changed, ManagerMessage.Refused, ManagerMessage.Failed],
  execute: () => Effect.die('scene'),
})

const managerView = managerBody.view
if (managerView === undefined) throw new Error('plugin-manager-body.ts has no view')

const managerScene = (given: ManagerModel, ...steps: ReadonlyArray<Scene.SceneStep<ManagerModel, ManagerMessage, undefined>>) =>
  Scene.scene({ update: managerBody.update, view: managerView }, Scene.given(given), ...steps)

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

const greeterSchema = jsonOf(
  Schema.Struct({
    greeting: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1))),
    loud: Schema.optionalKey(Schema.Boolean),
    times: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3 }))),
    mode: Schema.optionalKey(Schema.Literals(['short', 'long'])),
    accounts: Schema.optionalKey(Schema.Array(Schema.Struct({ id: Schema.String }))),
  }),
)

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

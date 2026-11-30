// @vitest-environment happy-dom
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator, Story } from '@effect/ui/testing'
import { assert, beforeEach, describe, it } from '@effect/vitest'
import type { PackSummary, PluginDetail, PluginSummary } from '@maocode/plugin-manager/contracts'
import { Effect, Schema } from 'effect'
import {
  ConfigurePlugin,
  InstallPlugin,
  LoadPluginDetail,
  LoadPlugins,
  PluginManagerEvents,
  PluginManagerMessage,
  PluginManagerNoDeps,
  RemovePlugin,
  SetPluginEnabled,
} from '../src/web/views/plugin-manager-component.ts'

/** The JSON Schema `plugin-manager.info` sends for a plugin's config (its Effect Schema, as JSON Schema). */
const jsonOf = (schema: Schema.Top): Schema.Json =>
  Schema.decodeUnknownSync(Schema.Json)(JSON.parse(JSON.stringify(Schema.toJsonSchemaDocument(schema).schema)))

const greeterSchema = jsonOf(
  Schema.Struct({
    greeting: Schema.optionalKey(Schema.String),
    loud: Schema.optionalKey(Schema.Boolean),
    times: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3 }))),
    mode: Schema.optionalKey(Schema.Literals(['short', 'long'])),
    accounts: Schema.optionalKey(Schema.Array(Schema.Struct({ id: Schema.String }))),
  }),
)

const summary = (fields: Partial<PluginSummary> & { readonly id: string }): PluginSummary => ({
  name: fields.id,
  description: '',
  kind: 'builtin',
  status: 'enabled',
  version: '1.0.0',
  source: 'builtin',
  exposes: [],
  calls: [],
  permissions: [],
  missing: [],
  placement: 'local',
  configurable: true,
  onboarding: 0,
  diagnostics: [],
  ...fields,
})

const detail = (configSchema: Schema.Json, config: Schema.Json | null): PluginDetail => ({
  ...summary({ id: 'greeter', name: 'Greeter', kind: 'installed', description: 'Greets people.' }),
  config,
  configSchema,
  settings: { installation: { enabled: null, config: null }, project: null },
  requires: [],
  lock: null,
  steps: [],
})

const pack: PackSummary = {
  name: 'coding-default',
  description: 'The everyday pack.',
  version: '1.0.0',
  plugins: [],
  contents: { plugins: ['threads'], agents: [], skills: [], triggers: [], mcpServers: [], prompts: [] },
  origin: 'builtin',
  applied: false,
  installed: null,
  readme: null,
}

const loaded = (plugins: ReadonlyArray<PluginSummary>, v1Ui: ReadonlyArray<string> = []) => PluginManagerMessage.Loaded({ plugins, packs: [pack], v1Ui })

const openedRow = HtmlLocator.role('button', { name: 'Greeter details' })
const times = Locator.attr('id', 'plugin-config-times')
const loud = Locator.attr('id', 'plugin-config-loud')
const save = Locator.attr('id', 'plugin-config-save')

describe('Settings › Plugins on Effect UI', () => {
  // The sheet a case opens is written to the URL (`plugin=`), and the next case's init reads it back.
  beforeEach(() => globalThis.history.replaceState(null, '', '/'))

  it.effect('scene: the list counts what is on, and a switch asks for that plugin to be disabled', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PluginManagerNoDeps, {})
      s.resolve(LoadPlugins, loaded([summary({ id: 'inbox' }), summary({ id: 'tracing', status: 'disabled' })]))
        .expect(Locator.attr('id', 'plugin-count'))
        .toHaveText('1 of 2 enabled')
        .expect(Locator.attr('data-plugin', 'inbox'))
        .toHaveAttribute('data-status', 'enabled')
        .click(Locator.attr('id', 'plugin-toggle-inbox'))
        .expectExact(SetPluginEnabled.make({ id: 'inbox', enabled: false, open: '' }))
        .resolve(SetPluginEnabled, PluginManagerMessage.Changed({ notice: 'Disabled inbox', open: '' }))
        .resolve(LoadPlugins, loaded([summary({ id: 'inbox', status: 'disabled' }), summary({ id: 'tracing', status: 'disabled' })]))
        .expect(Locator.attr('data-plugin', 'inbox'))
        .toHaveAttribute('data-status', 'disabled')
    }),
  )

  it.effect('scene: a plugin whose UI module is on the removed v1 API says its UI no longer loads, with the guide that moves it to v2', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PluginManagerNoDeps, {})
      s.resolve(LoadPlugins, loaded([summary({ id: 'inbox' }), summary({ id: 'legacy-panel' })], ['legacy-panel']))
        .expect(Locator.attr('data-v1-ui', 'legacy-panel'))
        .toHaveText('UI no longer loads: it uses the removed v1 UI API · Move it to v2')
        .expect(HtmlLocator.role('link', { name: 'Move it to v2' }))
        .toHaveAttribute('href', 'https://github.com/astahmer/maocode/blob/main/docs/guide/plugin-author.md#4b-user-interface-panels-and-slots')
        .expect(Locator.attr('data-v1-ui', 'inbox'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: install lists the permissions the plugin asks for, and only then sends the install with its grant', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PluginManagerNoDeps, {})
      s.resolve(LoadPlugins, loaded([]))
        .click(Locator.attr('id', 'plugin-install-open'))
        .expect(Locator.attr('id', 'plugin-install-source'))
        .toExist()
        .type(Locator.attr('id', 'plugin-install-source'), '/tmp/vault')
        .click(Locator.attr('id', 'plugin-install-submit'))
        .expectExact(InstallPlugin.make({ source: '/tmp/vault', path: '', grant: [] }))
        .resolve(InstallPlugin, PluginManagerMessage.AskedGrant({ missing: ['secret:TOKEN'] }))
        .expect(Locator.attr('data-permission', 'secret:TOKEN'))
        .toHaveText('secret:TOKEN')
        .click(Locator.attr('id', 'plugin-install-grant'))
        .expectExact(InstallPlugin.make({ source: '/tmp/vault', path: '', grant: ['secret:TOKEN'] }))
        .resolve(InstallPlugin, PluginManagerMessage.Failed({ message: 'scene' }))
    }),
  )

  it.effect('scene: cancelling the install form tells the page the form closed', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PluginManagerNoDeps, {})
      s.resolve(LoadPlugins, loaded([]))
        .click(Locator.attr('id', 'plugin-install-open'))
        .expect(Locator.attr('id', 'plugin-install-source'))
        .toExist()
        .click(Locator.attr('id', 'plugin-install-cancel'))
        .emitted(PluginManagerEvents.InstallClosed())
        .expect(Locator.attr('id', 'plugin-install-source'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: an install that finishes tells the page the form closed', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PluginManagerNoDeps, {})
      s.resolve(LoadPlugins, loaded([]))
        .click(Locator.attr('id', 'plugin-install-open'))
        .type(Locator.attr('id', 'plugin-install-source'), '/tmp/vault')
        .click(Locator.attr('id', 'plugin-install-submit'))
        .expectExact(InstallPlugin.make({ source: '/tmp/vault', path: '', grant: [] }))
        .resolve(InstallPlugin, PluginManagerMessage.Changed({ notice: 'Installed vault 1.0.0', open: '' }))
        .emitted(PluginManagerEvents.InstallClosed())
        .resolve(LoadPlugins, loaded([]))
        .expect(Locator.attr('id', 'plugin-install-source'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: an installed plugin removes in two clicks, the second one asking the operation to confirm', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PluginManagerNoDeps, {})
      s.resolve(LoadPlugins, loaded([detail(greeterSchema, null)]))
        .click(openedRow)
        .expectExact(LoadPluginDetail.make({ id: 'greeter' }))
        .resolve(LoadPluginDetail, PluginManagerMessage.ReceivedDetail({ detail: detail(greeterSchema, null) }))
        .click(Locator.attr('id', 'plugin-remove'))
        .expect(Locator.attr('id', 'plugin-remove-confirm'))
        .toExist()
        .click(Locator.attr('id', 'plugin-remove-confirm'))
        .expectExact(RemovePlugin.make({ id: 'greeter' }))
        .resolve(RemovePlugin, PluginManagerMessage.Changed({ notice: 'Removed greeter', open: '' }))
        .resolve(LoadPlugins, loaded([]))
    }),
  )

  it.effect('scene: a failed read shows why as an alert', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PluginManagerNoDeps, {})
      s.resolve(LoadPlugins, PluginManagerMessage.Failed({ message: 'Disconnected: retry' }))
        .expect(HtmlLocator.role('alert'))
        .toHaveText('Disconnected: retry')
    }),
  )

  it.effect('scene: the config form draws a switch, a bounded number and a list of objects from the plugin Schema', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PluginManagerNoDeps, {})
      s.resolve(LoadPlugins, loaded([detail(greeterSchema, null)]))
        .click(openedRow)
        .resolve(LoadPluginDetail, PluginManagerMessage.ReceivedDetail({ detail: detail(greeterSchema, null) }))
        .expect(loud)
        .toHaveAttribute('role', 'switch')
        .expect(times)
        .toHaveAttribute('min', '1')
        .expect(times)
        .toHaveAttribute('max', '3')
        .expect(Locator.inside(Locator.attr('data-field', 'accounts'), HtmlLocator.role('button', { name: 'Add' })))
        .toExist()
        .expect(Locator.inside(Locator.attr('data-field', 'accounts'), Locator.tag('textarea')))
        .toBeAbsent()
    }),
  )

  it.effect('scene: a value outside its bounds is refused under its field and sends nothing', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PluginManagerNoDeps, {})
      s.resolve(LoadPlugins, loaded([detail(greeterSchema, null)]))
        .click(openedRow)
        .resolve(LoadPluginDetail, PluginManagerMessage.ReceivedDetail({ detail: detail(greeterSchema, null) }))
        .change(times, '9')
        .click(save)
        .expect(Locator.inside(Locator.attr('data-field', 'times'), HtmlLocator.role('alert')))
        .toHaveText(/from 1 to 3/u)
    }),
  )

  it.effect('story: save sends the edited value the form built', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(PluginManagerNoDeps, {})
      assert.deepStrictEqual(s.subscriptions, ['pluginUrl', 'generations'])
      s.resolve(LoadPlugins, loaded([summary({ id: 'greeter' })]))
        .send(PluginManagerMessage.Opened({ id: 'greeter' }))
        .expectExact(LoadPluginDetail.make({ id: 'greeter' }))
        .resolve(LoadPluginDetail, PluginManagerMessage.ReceivedDetail({ detail: detail(greeterSchema, { greeting: 'hi', times: 2 }) }))
        .send(PluginManagerMessage.CommittedAt({ path: ['times'], text: '2' }))
        .send(PluginManagerMessage.SetAt({ path: ['loud'], value: true }))
        .send(PluginManagerMessage.CommittedAt({ path: ['greeting'], text: 'hey' }))
        .send(PluginManagerMessage.SavedConfig())
        .expectExact(ConfigurePlugin.make({ id: 'greeter', config: { greeting: 'hey', loud: true, times: 2 } }))
        .resolve(ConfigurePlugin, PluginManagerMessage.Failed({ message: 'scene' }))
    }),
  )

  it.effect('story: an emptied optional field leaves the saved config', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(PluginManagerNoDeps, {})
      s.resolve(LoadPlugins, loaded([summary({ id: 'greeter' })]))
        .send(PluginManagerMessage.Opened({ id: 'greeter' }))
        .expectExact(LoadPluginDetail.make({ id: 'greeter' }))
        .resolve(LoadPluginDetail, PluginManagerMessage.ReceivedDetail({ detail: detail(greeterSchema, { greeting: 'hi', times: 2 }) }))
        .send(PluginManagerMessage.CommittedAt({ path: ['times'], text: '' }))
        .send(PluginManagerMessage.SavedConfig())
        .expectExact(ConfigurePlugin.make({ id: 'greeter', config: { greeting: 'hi' } }))
        .resolve(ConfigurePlugin, PluginManagerMessage.Failed({ message: 'scene' }))
    }),
  )

  it.effect('story: an optional choice keeps a (default) entry that drops the value from the saved config', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(PluginManagerNoDeps, {})
      s.resolve(LoadPlugins, loaded([summary({ id: 'greeter' })]))
        .send(PluginManagerMessage.Opened({ id: 'greeter' }))
        .expectExact(LoadPluginDetail.make({ id: 'greeter' }))
        .resolve(LoadPluginDetail, PluginManagerMessage.ReceivedDetail({ detail: detail(greeterSchema, { mode: 'short' }) }))
        .send(PluginManagerMessage.CommittedAt({ path: ['mode'], text: '' }))
        .send(PluginManagerMessage.SavedConfig())
        .expectExact(ConfigurePlugin.make({ id: 'greeter', config: {} }))
        .resolve(ConfigurePlugin, PluginManagerMessage.Failed({ message: 'scene' }))
    }),
  )
})

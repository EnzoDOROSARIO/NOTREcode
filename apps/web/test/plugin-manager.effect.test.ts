// @vitest-environment happy-dom
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator, Story } from '@effect/ui/testing'
import { assert, beforeEach, describe, it } from '@effect/vitest'
import type { PackSummary, PluginDetail, PluginSummary } from '@maocode/plugin-manager/contracts'
import { PluginOperationFailed } from '@maocode/plugin-manager/contracts'
import { Effect, Schema } from 'effect'
import {
  AskDisable,
  AskRemovePack,
  EnablePlugins,
  LoadImpact,
  AskRemovePlugin,
  ConfigurePlugin,
  failureText,
  InstallPlugin,
  LoadPluginDetail,
  LoadPlugins,
  PluginManagerEvents,
  PluginManagerMessage,
  PluginManagerNoDeps,
  RemovePack,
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
  area: null,
  icon: null,
  screenshots: 0,
  core: false,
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
  gallery: [],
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

const loaded = (plugins: ReadonlyArray<PluginSummary>) => PluginManagerMessage.Loaded({ plugins, packs: [pack] })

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
        .toHaveText('1 of 2 on')
        .expect(Locator.attr('data-plugin', 'inbox'))
        .toHaveAttribute('data-status', 'enabled')
        .click(Locator.attr('id', 'plugin-toggle-inbox'))
        .expectExact(LoadImpact.make({ id: 'inbox' }))
        .resolve(LoadImpact, PluginManagerMessage.ReceivedImpact({ impact: { id: 'inbox', core: false, turnsOff: [], degrades: [], ui: [] } }))
        .expectExact(SetPluginEnabled.make({ id: 'inbox', enabled: false, open: '', withDependents: false }))
        .resolve(SetPluginEnabled, PluginManagerMessage.Changed({ notice: 'Disabled inbox', open: '' }))
        .resolve(LoadPlugins, loaded([summary({ id: 'inbox', status: 'disabled' }), summary({ id: 'tracing', status: 'disabled' })]))
        .expect(Locator.attr('data-plugin', 'inbox'))
        .toHaveAttribute('data-status', 'disabled')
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

  it.effect('scene: an installed plugin removes only on a yes in the page dialog', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PluginManagerNoDeps, {})
      s.resolve(LoadPlugins, loaded([detail(greeterSchema, null)]))
        .click(openedRow)
        .expectExact(LoadPluginDetail.make({ id: 'greeter' }))
        .resolve(LoadPluginDetail, PluginManagerMessage.ReceivedDetail({ detail: detail(greeterSchema, null) }))
        .click(Locator.attr('id', 'plugin-remove'))
        .expectExact(AskRemovePlugin.make({ id: 'greeter' }))
        .resolve(AskRemovePlugin, PluginManagerMessage.DeclinedConfirm())
        .expectNone()
        .click(Locator.attr('id', 'plugin-remove'))
        .resolve(AskRemovePlugin, PluginManagerMessage.Remove())
        .expectExact(RemovePlugin.make({ id: 'greeter' }))
        .resolve(RemovePlugin, PluginManagerMessage.Changed({ notice: 'Removed greeter', open: '' }))
        .resolve(LoadPlugins, loaded([]))
    }),
  )

  it.effect('scene: an installed pack removes only on a yes in the page dialog', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PluginManagerNoDeps, {})
      s.resolve(LoadPlugins, PluginManagerMessage.Loaded({ plugins: [], packs: [{ ...pack, installed: { at: 0, source: null, items: 1 } }] }))
        .click(Locator.attr('id', 'pack-remove-coding-default'))
        .expectExact(AskRemovePack.make({ name: 'coding-default' }))
        .resolve(AskRemovePack, PluginManagerMessage.DeclinedConfirm())
        .expectNone()
        .click(Locator.attr('id', 'pack-remove-coding-default'))
        .resolve(AskRemovePack, PluginManagerMessage.RemovePack({ name: 'coding-default' }))
        .expectExact(RemovePack.make({ name: 'coding-default' }))
        .resolve(RemovePack, PluginManagerMessage.Changed({ notice: 'Removed pack coding-default (1 items reverted)', open: '' }))
        .resolve(LoadPlugins, PluginManagerMessage.Loaded({ plugins: [], packs: [pack] }))
        .expect(Locator.attr('id', 'pack-remove-coding-default'))
        .toBeAbsent()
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

  /**
   * QA K21, finding 1: an install from a mistyped directory answered nothing beside the form; the sentence landed at
   * the end of the section, below 89 plugin rows and the pack list, where the person who just pressed Install is not
   * looking. The form is the action, so the alert belongs in it.
   */
  it.effect('scene: a failed install shows why inside the form it was submitted from', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PluginManagerNoDeps, {})
      s.resolve(LoadPlugins, loaded([]))
        .click(Locator.attr('id', 'plugin-install-open'))
        .type(Locator.attr('id', 'plugin-install-source'), 'nowhere/at/all')
        .click(Locator.attr('id', 'plugin-install-submit'))
        .expectExact(InstallPlugin.make({ source: 'nowhere/at/all', path: '', grant: [] }))
        .resolve(InstallPlugin, PluginManagerMessage.Failed({ message: 'nowhere/at/all is neither a directory — Pass a local directory' }))
        .expect(Locator.inside(Locator.attr('id', 'plugin-install'), HtmlLocator.role('alert')))
        .toHaveText('nowhere/at/all is neither a directory — Pass a local directory')
    }),
  )

  /** QA K21, finding 1: the sentence a person reads, not the error's internal tag. */
  it.effect('a failed call reads as its sentence and hint, without the error tag', () =>
    Effect.sync(() => {
      assert.strictEqual(
        failureText(new PluginOperationFailed({ message: 'nowhere/at/all is neither a directory', hint: 'Pass a local directory.' })),
        'nowhere/at/all is neither a directory — Pass a local directory.',
      )
      assert.strictEqual(failureText(new Error('boom')), 'Request failed; retry, or reload the page.', 'an unknown shape keeps the page sentence')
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

  it.effect('scene: grouped by area with on/total, the status segment filters and lands in the URL, Settings opens a configurable plugin', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PluginManagerNoDeps, {})
      s.resolve(
        LoadPlugins,
        loaded([
          summary({ id: 'threads', area: 'general', configurable: false }),
          summary({ id: 'inbox', area: 'general', status: 'disabled' }),
          summary({ id: 'usage', area: 'data' }),
          summary({ id: 'plugin-manager', area: 'plugins', core: true }),
        ]),
      )
        .expect(Locator.attr('id', 'plugin-area-general'))
        .toHaveText('General 1/2')
        .expect(Locator.attr('id', 'plugin-area-data'))
        .toHaveText('Data 1/1')
        .expect(Locator.attr('id', 'plugin-settings-threads'))
        .toBeAbsent()
        .expect(Locator.attr('id', 'plugin-toggle-plugin-manager'))
        .toHaveAttribute('disabled', '')
        .click(Locator.attr('id', 'plugin-status-off'))
        .expect(Locator.attr('data-plugin', 'threads'))
        .toBeAbsent()
        .expect(Locator.attr('data-plugin', 'inbox'))
        .toExist()
        .click(Locator.attr('id', 'plugin-settings-inbox'))
        .expectExact(LoadPluginDetail.make({ id: 'inbox' }))
        .resolve(LoadPluginDetail, PluginManagerMessage.Failed({ message: 'scene' }))
      assert.include(globalThis.location.search, 'pluginsStatus=off')
    }),
  )

  it.effect('scene: the origin and status a link carries are the filters the list opens with', () =>
    Effect.gen(function* () {
      globalThis.history.replaceState(null, '', '/?pluginsFrom=installed')
      const s = yield* HtmlScene.make(PluginManagerNoDeps, {})
      s.resolve(LoadPlugins, loaded([summary({ id: 'threads' }), summary({ id: 'greeter', kind: 'installed' })]))
        .expect(Locator.attr('id', 'plugin-from-installed'))
        .toHaveAttribute('aria-pressed', 'true')
        .expect(Locator.attr('data-plugin', 'threads'))
        .toBeAbsent()
        .expect(Locator.attr('data-plugin', 'greeter'))
        .toExist()
    }),
  )

  it.effect('scene: a plugin’s sheet opens it as a dock panel of its own', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PluginManagerNoDeps, {})
      s.resolve(LoadPlugins, loaded([detail(greeterSchema, null), summary({ id: 'inbox' })]))
        .click(openedRow)
        .expectExact(LoadPluginDetail.make({ id: 'greeter' }))
        .resolve(LoadPluginDetail, PluginManagerMessage.ReceivedDetail({ detail: detail(greeterSchema, null) }))
        .click(Locator.attr('id', 'plugin-open-panel'))
        .emitted(PluginManagerEvents.OpenPanel({ kind: 'plugin', params: { plugin: 'greeter' } }))
        .click(Locator.attr('id', 'plugin-back'))
        .click(HtmlLocator.role('button', { name: 'inbox details' }))
        .expectExact(LoadPluginDetail.make({ id: 'inbox' }))
        .resolve(LoadPluginDetail, PluginManagerMessage.ReceivedDetail({ detail: { ...detail(greeterSchema, null), id: 'inbox', name: 'inbox' } }))
        .click(Locator.attr('id', 'plugin-open-panel'))
        .emitted(PluginManagerEvents.OpenPanel({ kind: 'plugin', params: { plugin: 'inbox' } }))
    }),
  )

  it.effect('scene: turning off a plugin others need asks first, turns them off together, shows the follow-ups and undoes exactly that set', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PluginManagerNoDeps, {})
      const impact = {
        id: 'members',
        core: false,
        turnsOff: ['invites'],
        degrades: ['drop'],
        ui: [{ plugin: 'invites', kind: 'panel', id: 'invites', title: 'Invites', slot: null }],
      }
      s.resolve(LoadPlugins, loaded([summary({ id: 'members' }), summary({ id: 'invites' })]))
        .click(Locator.attr('id', 'plugin-toggle-members'))
        .expectExact(LoadImpact.make({ id: 'members' }))
        .resolve(LoadImpact, PluginManagerMessage.ReceivedImpact({ impact }))
        .expectExact(AskDisable.make({ id: 'members', turnsOff: ['invites'], degrades: ['drop'], ui: 1 }))
        .resolve(AskDisable, PluginManagerMessage.DeclinedConfirm())
        .expectNone()
        .click(Locator.attr('id', 'plugin-toggle-members'))
        .expectExact(LoadImpact.make({ id: 'members' }))
        .resolve(LoadImpact, PluginManagerMessage.ReceivedImpact({ impact }))
        .resolve(AskDisable, PluginManagerMessage.ConfirmedDisable({ id: 'members' }))
        .expectExact(SetPluginEnabled.make({ id: 'members', enabled: false, open: '', withDependents: true }))
        .resolve(
          SetPluginEnabled,
          PluginManagerMessage.Disabled({
            notice: 'Disabled members',
            open: '',
            undo: ['members', 'invites'],
            followUps: [{ plugin: 'processes', message: 'invites keeps a link server running', next: 'mao processes stop invites' }],
          }),
        )
        .resolve(LoadPlugins, loaded([summary({ id: 'members', status: 'disabled' }), summary({ id: 'invites', status: 'disabled' })]))
        .expect(Locator.attr('data-follow-up', 'processes'))
        .toHaveText('invites keeps a link server runningmao processes stop invites')
        .click(Locator.attr('id', 'plugin-undo'))
        .expectExact(EnablePlugins.make({ ids: ['members', 'invites'] }))
        .resolve(EnablePlugins, PluginManagerMessage.Changed({ notice: 'Turned back on members, invites', open: '' }))
        .resolve(LoadPlugins, loaded([summary({ id: 'members' }), summary({ id: 'invites' })]))
        .expect(Locator.attr('id', 'plugin-undo'))
        .toBeAbsent()
    }),
  )
})

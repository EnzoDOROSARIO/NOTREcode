// @vitest-environment happy-dom
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, beforeEach, describe, it } from '@effect/vitest'
import type { PackSummary, PluginDetail, PluginSummary } from '@notrecode/plugin-manager/contracts'
import { PluginOperationFailed } from '@notrecode/plugin-manager/contracts'
import { Effect, Schema } from 'effect'
import {
  AskDisable,
  AskRemovePack,
  EnablePlugins,
  LoadImpact,
  AskRemovePlugin,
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
  hosts: [],
  tags: [],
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
  pitch: null,
  useCases: [],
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

describe('Settings › Plugins on Effect UI', () => {
  // The sheet a case opens is written to the URL (`plugin=`), and the next case's init reads it back.
  beforeEach(() => globalThis.history.replaceState(null, '', '/'))

  it.effect('scene: Saving to names the own profile, a switch goes there, and This machine writes the installation', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PluginManagerNoDeps, {})
      s.resolve(
        LoadPlugins,
        PluginManagerMessage.Loaded({ plugins: [summary({ id: 'tracing', status: 'disabled' })], packs: [pack], profile: { name: 'alex', own: true } }),
      )
        .expect(Locator.attr('data-save-to', 'auto'))
        .toHaveText('alex profile')
        .click(Locator.attr('id', 'plugin-toggle-tracing'))
        .expectExact(SetPluginEnabled.make({ id: 'tracing', enabled: true, open: '', withDependents: false, scope: 'profile' }))
        .resolve(SetPluginEnabled, PluginManagerMessage.Changed({ notice: 'Enabled tracing', open: '' }))
        .resolve(LoadPlugins, loaded([summary({ id: 'tracing' })]))
        .click(Locator.attr('data-save-to', 'installation'))
        .click(Locator.attr('id', 'plugin-toggle-tracing'))
        .expectExact(LoadImpact.make({ id: 'tracing' }))
        .resolve(LoadImpact, PluginManagerMessage.ReceivedImpact({ impact: { id: 'tracing', core: false, turnsOff: [], degrades: [], ui: [] } }))
        .expectExact(SetPluginEnabled.make({ id: 'tracing', enabled: false, open: '', withDependents: false, scope: null }))
        .resolve(SetPluginEnabled, PluginManagerMessage.Changed({ notice: 'Disabled tracing', open: '' }))
        .resolve(LoadPlugins, loaded([summary({ id: 'tracing', status: 'disabled' })]))
      const builtin = yield* HtmlScene.make(PluginManagerNoDeps, {})
      builtin
        .resolve(LoadPlugins, PluginManagerMessage.Loaded({ plugins: [], packs: [pack], profile: { name: 'minimal', own: false } }))
        .expect(Locator.attr('id', 'plugin-new-profile'))
        .toHaveText('New profile')
    }),
  )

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
        .expectExact(SetPluginEnabled.make({ id: 'inbox', enabled: false, open: '', withDependents: false, scope: null }))
        .resolve(SetPluginEnabled, PluginManagerMessage.Changed({ notice: 'Disabled inbox', open: '' }))
        .resolve(LoadPlugins, loaded([summary({ id: 'inbox', status: 'disabled' }), summary({ id: 'tracing', status: 'disabled' })]))
        .expect(Locator.attr('data-plugin', 'inbox'))
        .toHaveAttribute('data-status', 'disabled')
    }),
  )

  /** Owner r26 #6: the page cannot turn off the plugin serving it; the switch says where to do it instead. */
  it.effect('scene: a plugin that serves this page has a read-only switch naming the command that turns it off', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PluginManagerNoDeps, {})
      s.resolve(LoadPlugins, loaded([summary({ id: 'web-app', name: 'Web app', hosts: ['web'] }), summary({ id: 'inbox' })]))
        .expect(Locator.attr('id', 'plugin-toggle-web-app'))
        .toBeDisabled()
        .expect(Locator.attr('id', 'plugin-toggle-web-app'))
        .toHaveAttribute('data-tip', 'Web app serves this page: turn it off from a terminal with notre plugins disable web-app')
        .expect(Locator.attr('id', 'plugin-toggle-inbox'))
        .toBeDisabled(false)
    }),
  )

  /** Owner r26 #1: a tag chip filters the list and lands in the URL; pressing it again shows every plugin. */
  it.effect('scene: a tag chip filters the list by tag and keeps it in the URL', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PluginManagerNoDeps, {})
      s.resolve(LoadPlugins, loaded([summary({ id: 'inbox', tags: ['collaboration'] }), summary({ id: 'tracing', tags: ['observability'] })]))
        .expect(Locator.attr('id', 'plugin-tag-observability'))
        .toHaveText('Observability1')
        .click(Locator.attr('id', 'plugin-tag-observability'))
        .expect(Locator.attr('id', 'plugin-tag-observability'))
        .toHaveAttribute('aria-pressed', 'true')
        .expect(Locator.attr('data-plugin', 'inbox'))
        .toBeAbsent()
        .expect(Locator.attr('data-plugin', 'tracing'))
        .toExist()
      assert.include(globalThis.location.search, 'pluginsTag=observability')
      s.click(Locator.attr('id', 'plugin-tag-observability')).expect(Locator.attr('data-plugin', 'inbox')).toExist()
      assert.notInclude(globalThis.location.search, 'pluginsTag')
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

  /** Owner r26 #4 (golden rule 15): the sheet draws Settings' own form for the plugin, applied as it changes; no second form, no Save. */
  it.effect('scene: a configurable plugin’s sheet draws Settings’ own form for it, with no Save button', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PluginManagerNoDeps, {})
      s.resolve(LoadPlugins, loaded([detail(greeterSchema, null)]))
        .click(openedRow)
        .resolve(LoadPluginDetail, PluginManagerMessage.ReceivedDetail({ detail: detail(greeterSchema, null) }))
        .expect(Locator.inside(Locator.attr('id', 'plugin-config'), Locator.attr('data-plugin-settings', 'greeter')))
        .toExist()
        .expect(Locator.attr('id', 'plugin-config-save'))
        .toBeAbsent()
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
        // The plugin moved to its panel: Settings is back on its list (VS Code's Extensions view after opening an editor).
        .expect(Locator.attr('id', 'plugin-sheet'))
        .toBeAbsent()
      assert.notInclude(globalThis.location.search, 'plugin=')
      s.click(HtmlLocator.role('button', { name: 'inbox details' }))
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
        .expectExact(SetPluginEnabled.make({ id: 'members', enabled: false, open: '', withDependents: true, scope: null }))
        .resolve(
          SetPluginEnabled,
          PluginManagerMessage.Disabled({
            notice: 'Disabled members',
            open: '',
            undo: ['members', 'invites'],
            followUps: [{ plugin: 'processes', message: 'invites keeps a link server running', next: 'notre processes stop invites' }],
          }),
        )
        .resolve(LoadPlugins, loaded([summary({ id: 'members', status: 'disabled' }), summary({ id: 'invites', status: 'disabled' })]))
        .expect(Locator.attr('data-follow-up', 'processes'))
        .toHaveText('invites keeps a link server runningnotre processes stop invites')
        .click(Locator.attr('id', 'plugin-undo'))
        .expectExact(EnablePlugins.make({ ids: ['members', 'invites'], scope: null }))
        .resolve(EnablePlugins, PluginManagerMessage.Changed({ notice: 'Turned back on members, invites', open: '' }))
        .resolve(LoadPlugins, loaded([summary({ id: 'members' }), summary({ id: 'invites' })]))
        .expect(Locator.attr('id', 'plugin-undo'))
        .toBeAbsent()
    }),
  )
})

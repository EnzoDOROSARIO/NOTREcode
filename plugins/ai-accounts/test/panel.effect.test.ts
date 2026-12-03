// @vitest-environment happy-dom
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import { SelectField, SelectFieldEvents } from '@maocode/web-plugin/select-field'
import { Effect } from 'effect'
import type { AccountView } from '../src/contracts.ts'
import type { AccountModelRow, AccountModelSettings } from '../src/panel-contracts.ts'
import { AiAccountsPanelNoDeps } from '../src/ui/panel.ts'
import { ChangeSettings, LoadAccounts, LoadSettings, PanelMessage, WriteAccount } from '../src/ui/panel-state.ts'

/**
 * DSH's AI accounts panel on Effect UI (owner round 7, r7-img3): the list of accounts and built-in providers, the
 * selected account's header and its Models / Settings / Usage tabs. Each scene drives one press and asserts the one
 * operation it asks for; the operations themselves are proven against the real store in `account-panel-ops.test.ts`.
 */

const view = (id: string, over: Partial<AccountView['account']> = {}, signedIn = true): AccountView => ({
  account: {
    id,
    kind: 'codex',
    displayName: `Codex ${id}`,
    host: 'local',
    profileDir: `/profiles/${id}`,
    secret: null,
    provider: null,
    enabled: true,
    priority: 0,
    labels: [],
    allowExtraUsage: false,
    createdAt: 1_767_225_600_000,
    ...over,
  },
  auth: { account: id, state: signedIn ? 'authenticated' : 'unauthenticated', method: signedIn ? 'chatgpt' : null, detail: '', checkedAt: 1_767_225_600_000 },
  quota: null,
})

const work = view('work')
const home = view('home', { displayName: 'Codex home', priority: 1 }, false)

const row = (id: string, over: Partial<AccountModelRow> = {}): AccountModelRow => ({
  id,
  efforts: ['low', 'medium', 'high'],
  effort: null,
  autoEffort: null,
  contextWindow: 400_000,
  contextWindowChoices: [128_000, 272_000],
  contextWindowOverride: null,
  shown: true,
  favorite: false,
  custom: false,
  overridden: false,
  ...over,
})

const models = ['gpt-6-luna', 'gpt-6.1-terra', 'gpt-5.5', 'gpt-5.5-mini', 'gpt-5', 'gpt-5-mini', 'gpt-4.1'].map(id => row(id))

const settingsOf = (account: string, over: Partial<AccountModelSettings> = {}): AccountModelSettings => ({
  account,
  kind: 'codex',
  inherit: false,
  defaultEffort: null,
  effortChoices: ['low', 'medium', 'high'],
  models,
  shown: models.length,
  available: models.length,
  catalog: { state: 'configured', detail: '7 models configured.' },
  ...over,
})

const loaded = (focus = '') =>
  PanelMessage.Loaded({
    accounts: [work, home],
    providers: [{ id: 'deepseek', label: 'DeepSeek', models: 2, available: true }],
    recovery: [],
    focus,
  })

/** A panel with its first read answered and the first account's models loaded. */
const opened = () =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(AiAccountsPanelNoDeps, {})
    return s.resolve(LoadAccounts, loaded()).resolve(LoadSettings, PanelMessage.LoadedSettings({ settings: settingsOf('work') }))
  })

describe('AI accounts panel', () => {
  it.effect('scene: the list draws each account and the built-in providers, the first selected, its models read', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(AiAccountsPanelNoDeps, {})
      s.resolve(LoadAccounts, loaded())
        .expectExact(LoadSettings.make({ account: 'work' }))
        .expect(Locator.attr('data-accounts-count', ''))
        .toHaveText('2')
        .expect(Locator.attr('data-account-card', 'work'))
        .toHaveAttribute('aria-current', 'true')
        // A signed-out account says so in words; a healthy one shows its dot alone.
        .expect(Locator.attr('data-account-card', 'home'))
        .toHaveText(/Sign-in expired/)
        .expect(Locator.attr('data-provider-card', 'deepseek'))
        .toHaveText(/DeepSeek.*Built-in provider/)
        .resolve(LoadSettings, PanelMessage.LoadedSettings({ settings: settingsOf('work') }))
    }),
  )

  it.effect('scene: the Models table folds after five rows, with the counts and the source column', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.expect(Locator.attr('data-model', 'gpt-6-luna'))
        .toExist()
        .expect(Locator.attr('data-model', 'gpt-5-mini'))
        .toBeAbsent()
        .expect(Locator.attr('data-model-fold', ''))
        .toHaveText(/Show 2 more models/)
        .expect(Locator.attr('data-model-counts', ''))
        .toHaveText('7 shown · 7 available')
        .click(Locator.attr('data-model-fold', ''))
        .expect(Locator.attr('data-model', 'gpt-4.1'))
        .toExist()
        .expect(Locator.attr('data-model-fold', ''))
        .toHaveText(/Show fewer models/)
    }),
  )

  it.effect('scene: Show, the star, an effort and a window are each one accounts.modelSettings.update', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.click(Locator.attr('data-model-show', 'gpt-5.5'))
        .expectExact(ChangeSettings.make({ change: { account: 'work', model: 'gpt-5.5', shown: false } }))
        .resolve(ChangeSettings, PanelMessage.LoadedSettings({ settings: settingsOf('work') }))
        .click(Locator.attr('data-model-star', 'gpt-5'))
        .expectExact(ChangeSettings.make({ change: { account: 'work', model: 'gpt-5', favorite: true } }))
        .resolve(ChangeSettings, PanelMessage.LoadedSettings({ settings: settingsOf('work') }))
        .childEmit(SelectField, 'effort-gpt-6-luna', SelectFieldEvents.Changed({ value: 'high' }))
        .expectExact(ChangeSettings.make({ change: { account: 'work', model: 'gpt-6-luna', effort: 'high' } }))
        .resolve(ChangeSettings, PanelMessage.LoadedSettings({ settings: settingsOf('work') }))
        .childEmit(SelectField, 'window-gpt-6-luna', SelectFieldEvents.Changed({ value: '128000' }))
        .expectExact(ChangeSettings.make({ change: { account: 'work', model: 'gpt-6-luna', contextWindow: 128_000 } }))
        .resolve(ChangeSettings, PanelMessage.LoadedSettings({ settings: settingsOf('work') }))
    }),
  )

  it.effect('scene: inheriting hides the Source column, and a custom model is added by id', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.childEmit(SelectField, 'mode', SelectFieldEvents.Changed({ value: 'inherit' }))
        .expectExact(ChangeSettings.make({ change: { account: 'work', inherit: true } }))
        .resolve(ChangeSettings, PanelMessage.LoadedSettings({ settings: settingsOf('work', { inherit: true }) }))
        .expect(Locator.attr('data-source', 'inherited'))
        .toBeAbsent()
        .click(Locator.attr('data-add-model', ''))
        .type(Locator.attr('data-custom-model', ''), 'gpt-7-preview')
        .click(Locator.attr('data-custom-model-add', ''))
        .expectExact(ChangeSettings.make({ change: { account: 'work', addModel: 'gpt-7-preview' } }))
        .resolve(ChangeSettings, PanelMessage.LoadedSettings({ settings: settingsOf('work') }))
    }),
  )

  it.effect('scene: Show this account, extra usage and the order are account writes', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.click(Locator.attr('id', 'show-work'))
        .expectExact(WriteAccount.make({ write: { _tag: 'Enable', account: 'work', enabled: false } }))
        .resolve(WriteAccount, PanelMessage.Changed({ notice: '' }))
        .resolve(LoadAccounts, loaded())
        .resolve(LoadSettings, PanelMessage.LoadedSettings({ settings: settingsOf('work') }))
        .click(Locator.attr('data-tab', 'settings'))
        .expect(Locator.attr('data-tab-panel', 'settings'))
        .toHaveText(/Account details.*Model defaults.*Routing and priority.*Extra usage/)
        .click(Locator.attr('id', 'extra-work'))
        .expectExact(WriteAccount.make({ write: { _tag: 'ExtraUsage', account: 'work', enabled: true } }))
        .resolve(WriteAccount, PanelMessage.Changed({ notice: '' }))
        .resolve(LoadAccounts, loaded())
        .resolve(LoadSettings, PanelMessage.LoadedSettings({ settings: settingsOf('work') }))
        .click(Locator.attr('data-move', 'later'))
        .expectExact(WriteAccount.make({ write: { _tag: 'Move', account: 'work', direction: 'later' } }))
        .resolve(WriteAccount, PanelMessage.Failed({ message: 'the store is locked' }))
    }),
  )

  it.effect('scene: opened on an account (the route chip), it starts on that account with its detail showing', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(AiAccountsPanelNoDeps, {})
      s.resolve(LoadAccounts, loaded('home'))
        .expectExact(LoadSettings.make({ account: 'home' }))
        .expect(Locator.attr('data-account-card', 'home'))
        .toHaveAttribute('aria-current', 'true')
        .expect(Locator.attr('data-ai-accounts-panel', ''))
        .toHaveAttribute('data-view', 'detail')
        // A narrow pane goes back to the list.
        .click(Locator.attr('data-panel-back', ''))
        .expect(Locator.attr('data-ai-accounts-panel', ''))
        .toHaveAttribute('data-view', 'list')
        .resolve(LoadSettings, PanelMessage.LoadedSettings({ settings: settingsOf('work') }))
    }),
  )

  it.effect('scene: a failed read says why', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(AiAccountsPanelNoDeps, {})
      s.resolve(LoadAccounts, PanelMessage.Failed({ message: 'accounts.list failed: the store is locked' }))
        .expect(Locator.attr('data-panel-error', ''))
        .toHaveText('accounts.list failed: the store is locked')
    }),
  )

  it.effect('scene: two panels keep their own selection, tab and search (writing plugins, rule 7)', () =>
    Effect.gen(function* () {
      const one = yield* opened()
      const two = yield* opened()
      one
        .click(Locator.attr('data-account-select', 'home'))
        .expectExact(LoadSettings.make({ account: 'home' }))
        .resolve(LoadSettings, PanelMessage.LoadedSettings({ settings: settingsOf('home') }))
        .click(Locator.attr('data-tab', 'usage'))
        .type(Locator.attr('data-account-search', ''), 'home')
      one.expect(Locator.attr('data-account-card', 'home')).toHaveAttribute('aria-current', 'true')
      one.expect(Locator.attr('data-tab-panel', 'usage')).toExist()
      one.expect(Locator.attr('data-account-card', 'work')).toBeAbsent()
      two.expect(Locator.attr('data-account-card', 'work')).toHaveAttribute('aria-current', 'true')
      two.expect(Locator.attr('data-tab-panel', 'models')).toExist()
      two.expect(Locator.attr('data-account-card', 'home')).toExist()
    }),
  )
})

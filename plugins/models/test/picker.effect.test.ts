// @vitest-environment happy-dom
import { RevealActiveListRow } from '@notrecode/web-plugin/keyboard-list'
import { IslandEvents } from '@notrecode/web-plugin'
import { HtmlCommand } from '@effect/ui/html'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { Popover, PopoverEvents } from '@effect/ui-kit'
import { Effect } from 'effect'
import type { ModelInfo } from '../src/contracts.ts'
import { LoadCatalog, LoadDetails, LoadFix, PickerMessage, PickerNoDeps, ReadFacts, SaveChains, SaveStartRoute, SaveThreadRoute } from '../src/ui/picker.ts'
import type { PickerAccount, PickerAgent, PickerCatalog } from '../src/ui/picker-rows.ts'
import { modelPicker } from '../src/ui-metadata.ts'

/**
 * The model picker as the models plugin's composer popover (`thread.composer.popover`, Wave 4c): it reads its catalog,
 * draws the models by who pays with the thread's route marked, and writes the thread's route, what new threads start on
 * and the fallback chains through `models.route.set` / `models.fallbacks.set`, telling the page what it kept.
 */

const agent = (id: string, modelChoices: PickerAgent['modelChoices'] = []): PickerAgent => ({ id, isDefault: id === 'default', modelChoices })

const model = (id: string, available: boolean): ModelInfo => ({ id, provider: id.split('/')[0] ?? id, available, price: null })

const baseCatalog: PickerCatalog = {
  agents: [agent('default'), agent('reviewer')],
  models: [model('scripted/default', true), model('scripted/alt', true), model('anthropic/claude', false)],
  accounts: [],
}

const thread = { threadId: 't1', anchor: 'composer-card', agent: 'default', model: 'scripted/default', effort: '', account: '' }

const claude: PickerAgent = { ...agent('claude', [{ id: 'claude-opus-5-5', accounts: ['claude-work'], available: true }]), external: true }
const claudeWork: PickerAccount = { id: 'claude-work', name: 'Claude Work', kind: 'claude', provider: null, left: 73, unavailable: '', reset: null }
const reserve: PickerAccount = { ...claudeWork, id: 'claude-reserve', name: 'Claude Reserve', left: 0, unavailable: 'Spent', reset: Date.UTC(2026, 11, 12, 14) }
const both: PickerAgent = { ...claude, modelChoices: [{ id: 'claude-opus-5-5', accounts: ['claude-work', 'claude-reserve'], available: true }] }
const accountsFix = { section: 'plugin:ai-accounts.accounts', title: 'Accounts' }

/** The picker opened on `facts` with `catalog`: its reads answered in the order it asks them. */
const opened = (input: { readonly catalog?: PickerCatalog; readonly facts?: Partial<typeof thread>; readonly fix?: typeof accountsFix | null } = {}) =>
  Effect.gen(function* () {
    const catalog = input.catalog ?? baseCatalog
    const s = yield* HtmlScene.make(PickerNoDeps, {})
    s.resolve(HtmlCommand.Focus, { found: true })
      .resolve(ReadFacts, PickerMessage.GotFacts({ facts: { ...thread, ...input.facts } }))
      .resolve(LoadDetails, PickerMessage.LoadedDetails({ chains: [], startRoute: null }))
      .resolve(LoadFix, PickerMessage.GotFix({ fix: input.fix ?? null }))
      .resolve(LoadCatalog, PickerMessage.LoadedCatalog({ catalog, read: false }))
      .resolve(LoadCatalog, PickerMessage.LoadedCatalog({ catalog, read: true }))

    return s
  })

const applied = (input: {
  readonly agent: string
  readonly model: string
  readonly account?: string
  readonly accountName?: string
  readonly effort?: string
  readonly close?: boolean
}) =>
  IslandEvents.RunCommand({
    command: 'picker.applied',
    input: {
      agent: input.agent,
      model: input.model,
      account: input.account ?? '',
      accountName: input.accountName ?? '',
      effort: input.effort ?? '',
      close: input.close ?? true,
    },
  })

describe('the models picker', () => {
  it('is declared as the composer popover the model chip opens', () => {
    assert.deepStrictEqual(
      [modelPicker.slot, modelPicker.id, modelPicker.when],
      ['thread.composer.popover', 'models.picker', [{ param: 'popover', equals: 'models.picker' }]],
    )
  })

  it.effect('models by who pays, the thread’s route marked, no agent rows, and an unserved model left out', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.expect(Locator.attr('data-value', 'model:scripted/default')).toHaveAttribute('data-selected', 'true')
      s.expect(Locator.attr('data-value', 'model:scripted/default')).toHaveAttribute('data-active', 'true')
      s.expect(Locator.attr('data-value', 'model:anthropic/claude')).toBeAbsent()
      // Every row says how it pays: a model no account pays for is local.
      s.expect(Locator.inside(Locator.attr('data-value', 'model:scripted/alt'), Locator.attr('data-part', 'row-left'))).toHaveText('local')
      s.expect(Locator.attr('data-value', 'agent:default')).toBeAbsent()
      // A pick writes the thread's route first, then the page shows it.
      s.click(Locator.attr('data-value', 'model:scripted/alt'))
      const route = { model: 'scripted/alt', account: null, effort: null }
      const kept = { agent: 'default', model: 'scripted/alt', account: '', accountName: '', effort: '', close: true }
      s.expectExact(SaveThreadRoute.make({ thread: 't1', route, applied: kept }))
        .resolve(SaveThreadRoute, PickerMessage.SavedThreadRoute({ applied: kept, error: '' }))
        .emitted(applied({ agent: 'default', model: 'scripted/alt' }))
    }),
  )

  it.effect('a new thread’s pick writes nothing: the page keeps it for the thread its first message makes', () =>
    Effect.gen(function* () {
      const s = yield* opened({ facts: { threadId: '' } })
      s.click(Locator.attr('data-value', 'model:scripted/alt')).emitted(applied({ agent: 'default', model: 'scripted/alt' }))
    }),
  )

  it.effect('a refused write keeps the picker open and says how to do it on the host', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.click(Locator.attr('data-value', 'model:scripted/alt'))
      const kept = { agent: 'default', model: 'scripted/alt', account: '', accountName: '', effort: '', close: true }
      s.resolve(
        SaveThreadRoute,
        PickerMessage.SavedThreadRoute({ applied: kept, error: 'Model selection could not be saved: denied. Pick it again to keep it for this thread.' }),
      )
      s.expectNone()
      s.expect(Locator.attr('role', 'alert')).toHaveText('Model selection could not be saved: denied. Pick it again to keep it for this thread.')
    }),
  )

  it.effect('the arrows move through the available rows, Enter picks the highlighted one, Escape closes', () =>
    Effect.gen(function* () {
      const s = yield* opened({ facts: { threadId: '' } })
      s.keydown(Locator.attr('id', 'picker-search'), 'ArrowDown')
      s.expect(Locator.attr('data-value', 'model:scripted/alt')).toHaveAttribute('data-active', 'true')
      s.keydown(Locator.attr('id', 'picker-search'), 'Enter').emitted(applied({ agent: 'default', model: 'scripted/alt' }))
      // Escape is the popover's to notice: it asks to close with that reason, which closes the composer popover.
      s.childEmit(Popover, 'model-picker-popover', PopoverEvents.RequestedClose({ reason: 'escape-key' })).emitted(
        IslandEvents.RunCommand({ command: 'composer.popover', input: { item: '' } }),
      )
    }),
  )

  it.effect('a query filters the rows; nothing matching says so', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.type(Locator.attr('id', 'picker-search'), 'zzz')
      s.expect(Locator.attr('id', 'picker-empty')).toHaveText('No models or accounts match.')
    }),
  )

  // Dogfood 2026-12-05 web #2: the plugin whose Settings section fixes an empty picker says so as data
  // (`SettingsSection.fixes`), and the list offers it.
  it.effect('nothing can run: the section a plugin declares fixes it opens from the empty list', () =>
    Effect.gen(function* () {
      const s = yield* opened({ catalog: { ...baseCatalog, agents: [agent('reviewer')], models: [] }, fix: accountsFix })
      s.expect(Locator.attr('id', 'picker-empty')).toHaveText('No model can run yet.')
      s.click(Locator.attr('id', 'picker-fix')).emitted(IslandEvents.RunCommand({ command: 'settings.section', input: { section: accountsFix.section } }))
    }),
  )

  it.effect('nothing can run and no plugin fixes it: the empty list names the host command, with no button', () =>
    Effect.gen(function* () {
      const s = yield* opened({ catalog: { ...baseCatalog, agents: [agent('reviewer')], models: [] } })
      s.expect(Locator.attr('id', 'picker-empty')).toHaveText('No model can run yet: add an AI account with notre accounts add on the host.')
      s.expect(Locator.attr('id', 'picker-fix')).toBeAbsent()
    }),
  )

  it.effect('a CLI model lists its accounts as chips with what is left; a spent one asks first', () =>
    Effect.gen(function* () {
      const s = yield* opened({
        catalog: { ...baseCatalog, agents: [agent('default'), both], accounts: [claudeWork, reserve] },
        facts: { threadId: '', agent: 'claude', model: 'claude/claude-opus-5-5', account: 'claude-work' },
      })
      const row = Locator.attr('data-value', 'choice:claude:claude-opus-5-5')
      s.expect(row).toHaveAttribute('data-selected', 'true')
      s.expect(Locator.inside(row, Locator.attr('data-part', 'row-account'))).toHaveText('Claude Work')
      s.expect(Locator.inside(row, Locator.attr('data-part', 'row-left'))).toHaveText('73%')
      s.expect(Locator.attr('data-account', 'claude-work')).toHaveAttribute('aria-checked', 'true')
      s.expect(Locator.attr('data-account', 'claude-work')).toHaveText('Claude Work73% left')
      // A spent account stays pickable, behind one more press.
      s.click(Locator.attr('data-account', 'claude-reserve'))
      s.expect(Locator.attr('data-account', 'claude-reserve')).toHaveText('Claude ReserveUse anyway? · resets Dec 12')
      s.click(Locator.attr('data-account', 'claude-reserve')).emitted(
        applied({ agent: 'claude', model: 'claude/claude-opus-5-5', account: 'claude-reserve', accountName: 'Claude Reserve' }),
      )
      // A CLI's model has no models.fallbacks chain to edit.
      s.expect(Locator.attr('data-part', 'picker-fallbacks')).toBeAbsent()
    }),
  )

  it.effect('a native model’s fallback chain is written through models.fallbacks.set; an effort keeps the picker open', () =>
    Effect.gen(function* () {
      const s = yield* opened({ facts: { threadId: '' } })
      s.click(Locator.attr('id', 'picker-add-fallback'))
      s.expect(Locator.attr('id', 'picker-fallback-banner')).toHaveText('Pick a fallback for scripted/defaultCancel')
      s.click(Locator.attr('data-value', 'model:scripted/alt'))
      const chains = [['scripted/default', 'scripted/alt']]
      s.expectExact(SaveChains.make({ chains })).resolve(SaveChains, PickerMessage.SavedChains({ chains, error: '' }))
      s.expect(Locator.attr('data-fallback', 'scripted/alt')).toExist()
      s.click(Locator.attr('data-effort', 'high')).emitted(applied({ agent: 'default', model: 'scripted/default', effort: 'high', close: false }))
    }),
  )

  it.effect('Use for new threads makes the shown model, account and effort what threads with no pick start on, in one press', () =>
    Effect.gen(function* () {
      const opus: PickerAgent = { ...claude, modelChoices: [{ id: 'claude-opus-5-5', accounts: ['claude-work'], available: true }] }
      const s = yield* opened({ catalog: { ...baseCatalog, agents: [agent('default'), opus], accounts: [claudeWork] } })
      s.keydown(Locator.attr('id', 'picker-search'), 'ArrowUp')
      s.expect(Locator.attr('id', 'picker-start')).toHaveText('Use for new threads')
      s.click(Locator.attr('id', 'picker-start'))
      const route = { model: 'claude/claude-opus-5-5', account: 'claude-work', effort: null }
      s.expectExact(SaveStartRoute.make({ route }))
        .resolve(SaveStartRoute, PickerMessage.SavedStartRoute({ startRoute: route, error: '' }))
        .emitted(IslandEvents.RunCommand({ command: 'picker.newthreads', input: {} }))
      s.expect(Locator.attr('id', 'picker-start')).toHaveText('Used for new threads')
    }),
  )

  // Council r3 (Opus): searching a provider whose accounts are all signed out left the details pane empty, a dead end.
  it.effect('a provider whose every account is signed out shows the sign-in step instead of an empty pane', () =>
    Effect.gen(function* () {
      const openaiKey: PickerAccount = {
        id: 'openai-key',
        name: 'OpenAI key',
        kind: 'api',
        provider: 'openai',
        left: null,
        unavailable: 'Signed out',
        reset: null,
      }
      const s = yield* opened({
        catalog: { ...baseCatalog, models: [model('openai/gpt-5', false), model('scripted/default', true)], accounts: [openaiKey] },
        fix: accountsFix,
      })
      s.type(Locator.attr('id', 'picker-search'), 'openai')
      s.expect(Locator.attr('data-value', 'model:openai/gpt-5')).toHaveAttribute('data-active', 'false')
      s.expect(Locator.attr('id', 'picker-signin')).toHaveText(/^openai\s*Signed out\s*Sign in…$/u)
      s.click(Locator.attr('id', 'picker-signin-button')).emitted(
        IslandEvents.RunCommand({ command: 'settings.section', input: { section: accountsFix.section } }),
      )
    }),
  )

  it.effect('a search naming a spent account shows it on the rows, and Enter asks before running on it', () =>
    Effect.gen(function* () {
      const s = yield* opened({ catalog: { ...baseCatalog, agents: [agent('default'), both], accounts: [claudeWork, reserve] }, facts: { threadId: '' } })
      s.type(Locator.attr('id', 'picker-search'), 'reserve')
      const row = Locator.attr('data-value', 'choice:claude:claude-opus-5-5')
      s.expect(Locator.inside(row, Locator.attr('data-part', 'row-account'))).toHaveText('Claude Reserve')
      s.expect(Locator.inside(row, Locator.attr('data-part', 'row-left'))).toHaveText('Spent')
      // The first Enter asks, as the spent chip's first press does; the second runs on that account.
      s.keydown(Locator.attr('id', 'picker-search'), 'Enter')
      s.expectNone()
      s.expect(Locator.attr('data-account', 'claude-reserve')).toHaveText('Claude ReserveUse anyway? · resets Dec 12')
      s.keydown(Locator.attr('id', 'picker-search'), 'Enter').emitted(
        applied({ agent: 'claude', model: 'claude/claude-opus-5-5', account: 'claude-reserve', accountName: 'Claude Reserve' }),
      )
    }),
  )

  it.effect('the list scrolls the thread’s route into view once the catalog lands', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PickerNoDeps, {})
      s.resolve(HtmlCommand.Focus, { found: true }).resolve(ReadFacts, PickerMessage.GotFacts({ facts: thread }))
      s.resolve(LoadCatalog, PickerMessage.LoadedCatalog({ catalog: baseCatalog, read: false }))
      s.expectMount(RevealActiveListRow({ id: 'model-option-model%3Ascripted%2Fdefault' }))
    }),
  )
})

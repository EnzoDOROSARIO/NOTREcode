import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { fill, maoCli, openSession, platform, press, pressKey, seeAttached, seeText, seeVisible, type Viewport } from './dev-session.ts'

/**
 * DSH's AI accounts panel (owner round 7, r7-img3): the accounts on the left, the selected one's header and its Models,
 * Settings and Usage tabs on the right. The thread header's route chip opens it on the account the thread runs on (owner
 * round 9, r9-img4); on a phone the panel shows the list, then the detail.
 */

const desktop: Viewport = { name: 'desktop', width: 1440, height: 900, colorScheme: 'light' }
const phone: Viewport = { name: 'phone', width: 390, height: 844, colorScheme: 'light', touch: true }
const modKey = globalThis.process?.platform === 'darwin' ? 'Meta' : 'Control'

const attachedWithin = (page: Page, selector: string, timeout: number) =>
  Effect.promise(() =>
    page
      .locator(selector)
      .first()
      .waitFor({ state: 'attached', timeout })
      .then(
        () => true,
        () => false,
      ),
  )

const openFromPalette = (page: Page) =>
  Effect.gen(function* () {
    const selector = '#palette-list [data-value="action:panel.open:ai-accounts"]'
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (!(yield* attachedWithin(page, '#palette-input', 20_000))) {
        yield* pressKey(page, `${modKey}+k`)
        continue
      }
      yield* fill(page, '#palette-input', 'Open AI accounts')
      if (yield* attachedWithin(page, selector, 20_000)) break
    }
    yield* Effect.promise(() => page.locator(selector).first().click())
  })

const addAccounts = (home: string) =>
  Effect.gen(function* () {
    yield* maoCli(home, ['ops', 'run', 'accounts.add', JSON.stringify({ id: 'codex-alex', kind: 'codex', displayName: 'Codex Alex' })])
    yield* maoCli(home, ['ops', 'run', 'accounts.add', JSON.stringify({ id: 'claude-work', kind: 'claude', displayName: 'Claude Work' })])
    yield* maoCli(home, [
      'ops',
      'run',
      'accounts.observeRateLimits',
      JSON.stringify({ account: 'claude-work', windows: [{ id: 'five_hour', usedPercent: 40, resetsAt: Date.UTC(2100, 0, 1), status: 'allowed' }] }),
    ])
  })

describe("web: DSH's AI accounts panel", () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      "the thread header's route chip opens the panel on the thread's account, with its Models, Settings and Usage tabs",
      () =>
        Effect.gen(function* () {
          const { open, home, paths, pageErrors } = yield* openSession(JSON.stringify([{ text: ['Hi.'] }]))
          yield* addAccounts(home)
          const page = yield* open(desktop)
          yield* fill(page, '#message-draft', 'First')
          yield* press(page, '#message-draft', 'Enter')
          yield* seeText(page, '#messages', 'Hi.')
          const thread = new URL(page.url()).searchParams.get('thread') ?? ''
          yield* maoCli(home, ['ops', 'run', 'accounts.select', JSON.stringify({ kind: 'claude', thread })])
          yield* Effect.promise(() => page.reload())
          yield* Effect.promise(() => page.locator('[data-route-account="claude-work"]').waitFor({ timeout: 20_000 }))
          yield* Effect.promise(() => page.locator('[data-route-account="claude-work"]').click())
          // The chip lists the thread's routes (owner round 11); the current one opens the panel on its account.
          yield* Effect.promise(() => page.locator('[data-route-list] [data-route-row="0"]').click())

          yield* seeVisible(page, '[data-ai-accounts-panel]', 30_000)
          yield* seeAttached(page, '[data-account-card="claude-work"][aria-current="true"]')
          yield* seeText(page, '[data-detail-head="claude-work"]', 'Claude Work')
          yield* seeText(page, '[data-accounts-count]', '2')
          yield* seeAttached(page, '[data-account-card="codex-alex"]')
          yield* seeAttached(page, '[data-tab-panel="models"]')
          yield* paths.shoot(page, 'ai-accounts/ai-accounts-desktop-01-models.png')

          yield* Effect.promise(() => page.locator('[data-tab="settings"]').click())
          yield* seeAttached(page, '[data-tab-panel="settings"]')
          yield* paths.shoot(page, 'ai-accounts/ai-accounts-desktop-02-settings.png')
          yield* Effect.promise(() => page.locator('[data-tab="usage"]').click())
          yield* seeAttached(page, '[data-tab-panel="usage"]')
          yield* paths.shoot(page, 'ai-accounts/ai-accounts-desktop-03-usage.png')

          // Another account is one press away; the search narrows the list.
          yield* Effect.promise(() => page.locator('[data-account-select="codex-alex"]').click())
          yield* seeText(page, '[data-detail-head="codex-alex"]', 'Codex Alex')
          yield* fill(page, '[data-account-search]', 'claude')
          yield* Effect.promise(() => page.locator('[data-account-card="codex-alex"]').waitFor({ state: 'detached', timeout: 10_000 }))
          yield* seeAttached(page, '[data-account-card="claude-work"]')
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      180_000,
    )

    it.effect(
      'on a phone the panel lists the accounts, a press shows that account, Back returns to the list',
      () =>
        Effect.gen(function* () {
          const { open, home, paths, pageErrors } = yield* openSession('[]')
          yield* addAccounts(home)
          const page = yield* open(phone)
          yield* seeAttached(page, '#connection[data-status="connected"]')
          yield* openFromPalette(page)
          yield* seeVisible(page, '[data-ai-accounts-panel][data-view="list"]', 60_000)
          yield* seeVisible(page, '[data-account-card="codex-alex"]')
          const target = yield* Effect.promise(() =>
            page.locator('[data-account-select="codex-alex"]').evaluate(element => element.getBoundingClientRect().height),
          )
          assert.isAtLeast(target, 44, 'an account card is a 44 px target')
          yield* paths.shoot(page, 'ai-accounts/ai-accounts-phone-01-list.png')

          yield* Effect.promise(() => page.locator('[data-account-select="codex-alex"]').click())
          yield* seeVisible(page, '[data-ai-accounts-panel][data-view="detail"] [data-detail-head="codex-alex"]', 10_000)
          yield* seeAttached(page, '[data-ai-accounts-panel] [data-model-counts]')
          yield* paths.shoot(page, 'ai-accounts/ai-accounts-phone-02-detail.png')
          yield* Effect.promise(() => page.locator('[data-panel-back]').click())
          yield* seeVisible(page, '[data-ai-accounts-panel][data-view="list"]', 10_000)
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      180_000,
    )
  })
})

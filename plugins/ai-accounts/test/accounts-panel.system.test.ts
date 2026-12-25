import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { fill, liveTimeout, notreCli, openLiveSession, platform, press, seeAttached, seeText, seeVisible, type Viewport } from '@notrecode/web-plugin/testing'
import { addAccounts, readLimits } from './panel-accounts.ts'

const artifacts = new URL('../artifacts', import.meta.url).pathname

/**
 * DSH's AI accounts panel (owner round 7, r7-img3): the accounts on the left, the selected one's header and its Models,
 * Settings and Usage tabs on the right. The thread header's route chip opens it on the account the thread runs on (owner
 * round 9, r9-img4). The list and its detail on a phone: `accounts-panel-list.system.test.ts`.
 */

const desktop: Viewport = { name: 'desktop', width: 1440, height: 900, colorScheme: 'light' }

describe("web: DSH's AI accounts panel", () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      "the thread header's route chip opens the panel on the thread's account, with its Models, Settings and Usage tabs",
      () =>
        Effect.gen(function* () {
          const { open, home, invoke, paths, pageErrors } = yield* openLiveSession(JSON.stringify([{ text: ['Hi.'] }]), { artifacts })
          yield* addAccounts({ invoke })
          const page = yield* open(desktop)
          yield* fill(page, '#message-draft', 'First')
          yield* press(page, '#message-draft', 'Enter')
          yield* seeText(page, '#messages', 'Hi.')
          const thread = new URL(page.url()).searchParams.get('thread') ?? ''
          // Opening the page can refresh the unsigned fixture. Report the turn's usage immediately before routing it.
          yield* readLimits({ home })
          yield* notreCli(home, ['ops', 'run', 'accounts.select', JSON.stringify({ kind: 'claude', thread })])
          yield* Effect.promise(() => page.reload())
          yield* Effect.promise(() => page.locator('[data-route-account="claude-work"]').waitFor({ timeout: 20_000 }))
          yield* Effect.promise(() => page.locator('[data-route-account="claude-work"]').click())
          // The chip lists the thread's routes (owner round 11); the current one opens the panel on its account.
          yield* Effect.promise(() => page.locator('[data-route-list] [data-route-row="0"]').click())

          yield* seeVisible(page, '[data-ai-accounts-panel]', 30_000)
          yield* seeText(page, '[data-detail-head="claude-work"]', 'Claude Work')
          yield* seeText(page, '[data-accounts-count]', '2')
          yield* seeAttached(page, '[data-tab-panel="models"]')
          yield* paths.shoot(page, 'ai-accounts/ai-accounts-desktop-01-models.png')

          yield* Effect.promise(() => page.locator('[data-tab="settings"]').click())
          yield* seeAttached(page, '[data-tab-panel="settings"]')
          yield* paths.shoot(page, 'ai-accounts/ai-accounts-desktop-02-settings.png')
          yield* Effect.promise(() => page.locator('[data-tab="usage"]').click())
          yield* seeAttached(page, '[data-tab-panel="usage"]')
          yield* paths.shoot(page, 'ai-accounts/ai-accounts-desktop-03-usage.png')

          // Back to the list (every account, grouped by provider), another account is one press away; the search narrows it.
          yield* Effect.promise(() => page.locator('[data-panel-back]').click())
          yield* Effect.promise(() => page.locator('[data-account-open="codex-mine"]').click())
          yield* seeText(page, '[data-detail-head="codex-mine"]', 'Codex Mine')
          yield* Effect.promise(() => page.locator('[data-panel-back]').click())
          yield* fill(page, '[data-account-search]', 'claude')
          yield* Effect.promise(() => page.locator('[data-account-row="codex-mine"]').waitFor({ state: 'detached', timeout: 10_000 }))
          yield* seeAttached(page, '[data-account-row="claude-work"]')
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      liveTimeout,
    )
  })
})

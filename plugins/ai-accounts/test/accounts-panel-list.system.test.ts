import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Schema } from 'effect'
import { liveTimeout, openLiveSession, paletteRow, platform, seeAttached, seeText, seeVisible, type Viewport } from '@notrecode/web-plugin/testing'
import { addAccounts, readLimits } from './panel-accounts.ts'

const Added = Schema.Struct({ profileDir: Schema.String })
const artifacts = new URL('../artifacts', import.meta.url).pathname

/**
 * The AI accounts panel opened from the palette: a check of one account, and the list then the detail on a phone. Apart
 * from `accounts-panel.system.test.ts` because each of the two files waits for whole `notre` starts.
 */

const desktop: Viewport = { name: 'desktop', width: 1440, height: 900, colorScheme: 'light' }
const phone: Viewport = { name: 'phone', width: 390, height: 844, colorScheme: 'light', touch: true }

describe("web: DSH's AI accounts panel from the palette", () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'Check again says Checking… at once, and a Copilot sign-in the CLI recorded reads Connected',
      () =>
        Effect.gen(function* () {
          const { open, invoke, paths, pageErrors } = yield* openLiveSession('[]', { artifacts })
          const { profileDir } = Schema.decodeUnknownSync(Added)(yield* invoke('accounts.add', { id: 'copilot-r13', kind: 'copilot', displayName: 'Copilot' }))
          const page = yield* open(desktop)
          yield* seeAttached(page, '#connection[data-status="connected"]')
          yield* paletteRow({ page, query: 'Open AI accounts', value: 'action:panel.open:ai-accounts' })
          yield* Effect.promise(() => page.locator('[data-account-open="copilot-r13"]').click({ timeout: 60_000 }))
          // The page's first read checks the new account by itself, and nobody signed in to its profile yet.
          yield* seeVisible(page, '[data-detail-head="copilot-r13"] [data-status="Unconfirmed"]', 60_000)
          // What `copilot login` leaves in the profile: the server reads who signed in, never the token.
          const fs = yield* FileSystem.FileSystem
          yield* fs.writeFileString(
            `${profileDir}/config.json`,
            `// copilot\n${JSON.stringify({ lastLoggedInUser: { host: 'https://github.com', login: 'octo' } })}\n`,
          )
          // Every status the header shows from the press on.
          yield* Effect.promise(() =>
            page.evaluate(() => {
              const seen: Array<string> = []
              const head = document.querySelector('[data-detail-head="copilot-r13"]')
              if (head === null) return
              new MutationObserver(() => {
                const label = head.querySelector('[data-status]')?.getAttribute('data-status') ?? ''
                if (seen.at(-1) !== label) seen.push(label)
                document.body.dataset['seenStatuses'] = seen.join('|')
              }).observe(head, { subtree: true, childList: true, attributes: true, characterData: true })
            }),
          )
          yield* Effect.promise(() => page.locator('[data-header-menu]').click())
          yield* Effect.promise(() => page.locator('[data-panel-menu] [data-menu-item="check"]').click())
          yield* seeVisible(page, '[data-detail-head="copilot-r13"] [data-status="Connected"]', 20_000)
          const statuses = (yield* Effect.promise(() => page.evaluate(() => document.body.dataset['seenStatuses'] ?? ''))).split('|')
          assert.deepInclude(statuses, 'Checking…', 'the press shows its pending state before the answer')
          assert.strictEqual(yield* Effect.promise(() => page.locator('[data-panel-notice]').textContent()), '', 'a check says nothing above the panel')
          yield* seeText(page, '[data-detail-head="copilot-r13"]', 'octo')
          yield* paths.shoot(page, 'accounts-r13/accounts-r13-desktop-checked.png')
          yield* Effect.promise(() => page.setViewportSize({ width: phone.width, height: phone.height }))
          // Back on the list, the row carries the same verdict (a healthy account says nothing beside its windows), then its detail.
          yield* Effect.promise(() => page.locator('[data-panel-back]').click())
          yield* seeAttached(page, '[data-account-row="copilot-r13"] [data-part="account-state"][data-health="healthy"]')
          yield* Effect.promise(() => page.locator('[data-account-open="copilot-r13"]').click())
          yield* seeVisible(page, '[data-detail-head="copilot-r13"] [data-status="Connected"]', 10_000)
          yield* paths.shoot(page, 'accounts-r13/accounts-r13-phone-checked.png')
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      liveTimeout,
    )

    it.effect(
      'on a phone the panel lists the accounts, a press shows that account, Back returns to the list',
      () =>
        Effect.gen(function* () {
          const { open, home, invoke, paths, pageErrors } = yield* openLiveSession('[]', { artifacts })
          yield* addAccounts({ invoke })
          yield* readLimits({ home })
          const page = yield* open(phone)
          yield* seeAttached(page, '#connection[data-status="connected"]')
          yield* paletteRow({ page, query: 'Open AI accounts', value: 'action:panel.open:ai-accounts' })
          yield* seeVisible(page, '[data-ai-accounts-panel][data-view="list"]', 60_000)
          yield* seeVisible(page, '[data-account-row="codex-mine"]')
          yield* paths.shoot(page, 'ai-accounts/ai-accounts-phone-01-list.png')

          yield* Effect.promise(() => page.locator('[data-account-open="codex-mine"]').click())
          yield* seeVisible(page, '[data-ai-accounts-panel][data-view="detail"] [data-detail-head="codex-mine"]', 10_000)
          yield* seeAttached(page, '[data-ai-accounts-panel] [data-model-counts]')
          yield* paths.shoot(page, 'ai-accounts/ai-accounts-phone-02-detail.png')
          yield* Effect.promise(() => page.locator('[data-panel-back]').click())
          yield* seeVisible(page, '[data-ai-accounts-panel][data-view="list"]', 10_000)
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      liveTimeout,
    )
  })
})

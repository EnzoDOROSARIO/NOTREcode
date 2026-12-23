import { assert, describe, it } from '@effect/vitest'
import { Clock, Effect, FileSystem, Schema } from 'effect'
import {
  fill,
  liveTimeout,
  notreCli,
  openLiveSession,
  paletteRow,
  platform,
  press,
  seeAttached,
  seeText,
  seeVisible,
  type Viewport,
} from '@notrecode/web-plugin/testing'

const Added = Schema.Struct({ profileDir: Schema.String })
const artifacts = new URL('../artifacts', import.meta.url).pathname

/**
 * DSH's AI accounts panel (owner round 7, r7-img3): the accounts on the left, the selected one's header and its Models,
 * Settings and Usage tabs on the right. The thread header's route chip opens it on the account the thread runs on (owner
 * round 9, r9-img4); on a phone the panel shows the list, then the detail.
 */

const desktop: Viewport = { name: 'desktop', width: 1440, height: 900, colorScheme: 'light' }
const phone: Viewport = { name: 'phone', width: 390, height: 844, colorScheme: 'light', touch: true }
const addAccounts = ({ home, invoke }: Pick<Effect.Success<ReturnType<typeof openLiveSession>>, 'home' | 'invoke'>) =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis
    yield* invoke('accounts.add', { id: 'codex-mine', kind: 'codex', displayName: 'Codex Mine' })
    yield* invoke('accounts.add', { id: 'claude-work', kind: 'claude', displayName: 'Claude Work' })
    // The gateway's own reading: no page may write it, so the CLI does.
    yield* notreCli(home, [
      'ops',
      'run',
      'accounts.observeRateLimits',
      JSON.stringify({
        account: 'claude-work',
        windows: [
          { id: 'five_hour', usedPercent: 40, resetsAt: now + 3 * 3_600_000, status: 'allowed' },
          { id: 'seven_day', usedPercent: 88, resetsAt: now + 75 * 3_600_000, status: 'allowed' },
        ],
      }),
    ])
  })

describe("web: DSH's AI accounts panel", () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      "the thread header's route chip opens the panel on the thread's account, with its Models, Settings and Usage tabs",
      () =>
        Effect.gen(function* () {
          const { open, home, invoke, paths, pageErrors } = yield* openLiveSession(JSON.stringify([{ text: ['Hi.'] }]), { artifacts })
          yield* addAccounts({ home, invoke })
          const page = yield* open(desktop)
          yield* fill(page, '#message-draft', 'First')
          yield* press(page, '#message-draft', 'Enter')
          yield* seeText(page, '#messages', 'Hi.')
          const thread = new URL(page.url()).searchParams.get('thread') ?? ''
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
          yield* addAccounts({ home, invoke })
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

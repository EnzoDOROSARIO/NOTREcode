import { assert, describe, it } from '@effect/vitest'
import { fixtureClis } from '@notrecode/cli-testing/fixture-clis'
import { Effect, FileSystem, Schema } from 'effect'
import { liveTimeout, openSession, paletteRow, platform, seeAttached, seeText, seeVisible, type Viewport } from '@notrecode/web-plugin/testing'
import { readLimits } from './panel-accounts.ts'

const Added = Schema.Struct({ profileDir: Schema.String })
const artifacts = new URL('../artifacts', import.meta.url).pathname

/**
 * Copilot's monthly allowance on the AI accounts panel, read through the CLI's own server mode by a running server (a
 * stand-in CLI: 1,766 of 7,000 used): the list row and the Usage tab say the share and how many are left, how
 * many are used and when they reset, beside another account's percent. A browser file because the claim is how the words
 * fit at 1280 and 390.
 */

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800, colorScheme: 'light' }
const phone: Viewport = { name: 'phone', width: 390, height: 844, colorScheme: 'light', touch: true }

describe('web: Copilot monthly allowance in the AI accounts panel', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'the row and the Usage tab say how much is left, how much is used of the plan and when it resets',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-copilot-quota-' })
          const clis = yield* fixtureClis({
            root,
            home: root,
            copilot: true,
            profiles: { 'copilot-1': { loggedIn: true, premiumUsed: 1_766, premiumLimit: 7_000 } },
          })
          const { open, home, invoke, paths, pageErrors } = yield* openSession('[]', { artifacts, env: { PATH: `${clis}:${process.env.PATH ?? ''}` } })
          yield* invoke('accounts.add', { id: 'claude-work', kind: 'claude', displayName: 'Claude Work' })
          yield* readLimits({ home })
          const { profileDir } = Schema.decodeUnknownSync(Added)(
            yield* invoke('accounts.add', { id: 'copilot-1', kind: 'copilot', displayName: 'GitHub Copilot 1' }),
          )
          // What `copilot login` leaves in the profile: who signed in, never a token.
          yield* fs.writeFileString(`${profileDir}/config.json`, JSON.stringify({ lastLoggedInUser: { host: 'https://github.com', login: 'octo' } }))
          assert.deepInclude(yield* invoke('accounts.quota', { account: 'copilot-1' }), { state: 'known', exhausted: false })

          for (const viewport of [desktop, phone]) {
            const page = yield* open(viewport)
            yield* seeAttached(page, '#connection[data-status="connected"]')
            yield* paletteRow({ page, query: 'Open AI accounts', value: 'action:panel.open:ai-accounts' })
            yield* seeVisible(page, '[data-ai-accounts-panel]', 60_000)
            yield* seeText(page, '[data-account-row="copilot-1"]', '75% · 5,234 left')
            // The words fit their cell: nothing is cut to an ellipsis.
            const cut = yield* Effect.promise(() =>
              page
                .locator('[data-account-row="copilot-1"]')
                .getByText('1,766 of 7,000 used', { exact: true })
                .first()
                .evaluate(element => element.scrollWidth > element.clientWidth + 1),
            )
            yield* paths.shoot(page, `ai-accounts/copilot-quota-${viewport.name}-01-list.png`)
            assert.isFalse(cut, `"1,766 of 7,000 used" fits its cell on a ${viewport.name}`)

            yield* Effect.promise(() => page.locator('[data-account-open="copilot-1"]').click())
            yield* seeVisible(page, '[data-detail-head="copilot-1"]', 10_000)
            yield* Effect.promise(() => page.locator('[data-tab="usage"]').click())
            yield* seeText(page, '[data-tab-panel="usage"]', '75% · 5,234 left')
            yield* seeText(page, '[data-tab-panel="usage"]', '1,766 of 7,000 used')
            yield* seeText(page, '[data-tab-panel="usage"]', 'Resets in')
            yield* paths.shoot(page, `ai-accounts/copilot-quota-${viewport.name}-02-usage.png`)
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      liveTimeout,
    )
  })
})

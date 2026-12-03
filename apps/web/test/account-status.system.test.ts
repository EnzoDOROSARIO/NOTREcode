import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { fill, maoCli, openSession, platform, press, seeText, type Viewport } from './dev-session.ts'

/**
 * DSH's account chips in the status bar: each enabled account's initials, a bar for its fullest window, the percent and
 * the time to reset; a press opens the account cards, a full window reads as its limit.
 */

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }
describe('web: the account chips in the status bar', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'draws a chip per account with what is left and its reset, opens the account cards, and runs the chip menu',
      () =>
        Effect.gen(function* () {
          // A turn that parks on its approval: a thread the account works for until someone answers.
          const { open, home, paths, pageErrors } = yield* openSession(
            JSON.stringify([{ text: ['Writing.'], toolCalls: [{ name: 'demo_write', params: { text: 'note' } }] }]),
          )
          const inTwoHours = Date.UTC(2100, 0, 1)
          yield* maoCli(home, ['ops', 'run', 'accounts.add', JSON.stringify({ id: 'claude-alex', kind: 'claude', displayName: 'Claude Alex' })])
          yield* maoCli(home, [
            'ops',
            'run',
            'accounts.observeRateLimits',
            JSON.stringify({
              account: 'claude-alex',
              windows: [
                { id: 'five_hour', usedPercent: 72, resetsAt: inTwoHours, status: 'allowed' },
                { id: 'seven_day', usedPercent: 30, resetsAt: inTwoHours, status: 'allowed' },
              ],
            }),
          ])
          // A second account whose plan window is spent: its card is tinted and says so.
          yield* maoCli(home, ['ops', 'run', 'accounts.add', JSON.stringify({ id: 'codex-team', kind: 'codex', displayName: 'Codex Team' })])
          yield* maoCli(home, [
            'ops',
            'run',
            'accounts.observeRateLimits',
            JSON.stringify({ account: 'codex-team', windows: [{ id: 'weekly', usedPercent: 100, resetsAt: inTwoHours, status: 'rejected' }] }),
          ])
          const page = yield* open(desktop)
          yield* fill(page, '#message-draft', 'Write a note')
          yield* press(page, '#message-draft', 'Enter')
          yield* seeText(page, '#approval', 'Demo write')
          const thread = new URL(page.url()).searchParams.get('thread') ?? ''
          // The routing a turn on that account records (an external CLI turn leases it the same way).
          yield* maoCli(home, ['ops', 'run', 'accounts.select', JSON.stringify({ kind: 'claude', thread })])
          yield* Effect.promise(() => page.reload())
          yield* seeText(page, '[data-account-chip="claude-alex"] [data-part="account-working"]', '1')
          yield* seeText(page, '[data-account-chip="claude-alex"]', 'CA')
          // What is left, as DSH says it: 72 % used is 28 % left.
          yield* seeText(page, '[data-account-chip="claude-alex"]', '28%')
          const tooltip = (yield* Effect.promise(() => page.locator('[data-account-chip="claude-alex"]').getAttribute('title'))) ?? ''
          assert.match(tooltip, /: 28% left · resets in \d+d \d+h · /u)
          assert.include(tooltip, 'In use by this thread')
          yield* seeText(page, '[data-account-chip="codex-team"]', 'limit')
          yield* paths.shoot(page, 'thread-list/account-chips-desktop.png')
          yield* Effect.promise(() => page.locator('[data-account-chip="claude-alex"]').click())
          yield* seeText(page, '[data-account-card="claude-alex"]', 'Claude Alex')
          const card = yield* Effect.promise(() => page.locator('[data-account-card="claude-alex"]').innerText())
          assert.include(card, '70% left')
          assert.include(card, 'Working for 1 thread')
          assert.include(card, 'Updated just now')
          yield* seeText(page, '[data-account-card="codex-team"] [data-part="account-limit"]', 'Limit reached')
          yield* seeText(page, '[data-account-card="codex-team"]', '0% left · limit reached')
          yield* paths.shoot(page, 'thread-list/account-cards-desktop.png')

          // Enable account off: the chip leaves the bar, the card stays to turn it back on.
          yield* Effect.promise(() => page.locator('[data-account-enable="codex-team"]').click())
          yield* Effect.promise(() => page.locator('[data-account-chip="codex-team"]').waitFor({ state: 'detached', timeout: 10_000 }))
          assert.strictEqual(yield* Effect.promise(() => page.locator('[data-account-enable="codex-team"]').getAttribute('aria-checked')), 'false')
          const stored = yield* maoCli(home, ['ops', 'run', 'accounts.list', JSON.stringify({ kind: 'codex' })])
          assert.include(stored.replace(/\s+/gu, ''), '"enabled":false', 'the toggle wrote accounts.disable')
          yield* Effect.promise(() => page.locator('[data-account-enable="codex-team"]').click())
          yield* seeText(page, '[data-account-chip="codex-team"]', 'limit')
          yield* Effect.promise(() => page.keyboard.press('Escape'))

          // DSH's chip menu, on a right click.
          const chipMenu = (account: string) =>
            Effect.promise(async () => {
              await page.locator(`[data-account-chip="${account}"]`).click({ button: 'right' })
              console.log(
                'MENU',
                await page.evaluate(() => {
                  const m = document.getElementById('account-chip-menu')
                  const row = document.querySelector('[data-part="account-status"]')
                  return JSON.stringify({
                    menu: m?.outerHTML.slice(0, 300) ?? null,
                    open: m?.parentElement?.matches(':popover-open'),
                    row: row?.outerHTML.slice(0, 300),
                    ctx: document.querySelectorAll('[data-menu-context]').length,
                  })
                }),
              )
              await page.locator('#account-chip-menu [data-chip-action]').first().waitFor({ state: 'visible', timeout: 5_000 })
              // Placed against the chip once the chip is measured, a frame after the menu opened.
              await page.waitForFunction(
                () => !['', '0px'].includes(document.getElementById('account-chip-menu')?.parentElement?.style.getPropertyValue('--anchor-width') ?? ''),
                null,
                { timeout: 5_000 },
              )
            })
          const pick = (value: string) =>
            Effect.promise(async () => {
              await page.locator(`#account-chip-menu [data-chip-action="${value}"]`).click()
              await page.locator('#account-chip-menu').waitFor({ state: 'hidden', timeout: 5_000 })
            })
          const order = Effect.promise(() =>
            page.locator('[data-account-chip]').evaluateAll(chips => chips.map(chip => chip.getAttribute('data-account-chip'))),
          )

          // Use this account for this thread: the routing record says a person chose it.
          yield* chipMenu('codex-team')
          yield* paths.shoot(page, 'thread-list/account-chip-menu-desktop.png')
          yield* pick('use')
          const routed = yield* maoCli(home, ['ops', 'run', 'accounts.thread', JSON.stringify({ thread })])
          assert.include(routed.replace(/\s+/gu, ''), '"account":"codex-team","pinned":true')
          yield* chipMenu('codex-team')
          yield* seeText(page, '#account-chip-menu', 'Stop using it for this thread')
          yield* Effect.promise(() => page.keyboard.press('Escape'))

          // Pin puts it first; Move right puts it back; Hide takes it off the bar until Show all hidden.
          assert.deepStrictEqual(yield* order, ['claude-alex', 'codex-team'])
          yield* chipMenu('codex-team')
          yield* pick('pin')
          yield* Effect.promise(() =>
            page.waitForFunction(() => document.querySelector('[data-account-chip]')?.getAttribute('data-account-chip') === 'codex-team', null, {
              timeout: 5_000,
            }),
          )
          yield* chipMenu('codex-team')
          yield* pick('unpin')
          yield* chipMenu('claude-alex')
          yield* pick('right')
          yield* Effect.promise(() =>
            page.waitForFunction(() => document.querySelector('[data-account-chip]')?.getAttribute('data-account-chip') === 'codex-team', null, {
              timeout: 5_000,
            }),
          )
          yield* chipMenu('codex-team')
          yield* pick('hide')
          yield* Effect.promise(() => page.locator('[data-account-chip="codex-team"]').waitFor({ state: 'detached', timeout: 5_000 }))
          yield* chipMenu('claude-alex')
          yield* seeText(page, '#account-chip-menu [data-chip-action="show-hidden"]', 'Show all hidden (1)')
          yield* pick('short-names')
          yield* Effect.promise(() => page.locator('[data-account-chip="claude-alex"]', { hasText: 'CA' }).waitFor({ state: 'detached', timeout: 5_000 }))
          yield* chipMenu('claude-alex')
          yield* pick('show-hidden')
          yield* seeText(page, '[data-account-chip="codex-team"]', 'limit')
          // The preferences are the installation's setting, so a reload (or another page) draws the same bar.
          const prefs = yield* maoCli(home, ['config', 'get', 'web.statusChips', '--json'])
          assert.include(prefs.replace(/\s+/gu, ''), '"shortNames":false')
          yield* Effect.promise(() => page.reload())
          assert.deepStrictEqual(
            yield* Effect.promise(() =>
              page
                .locator('[data-account-chip]')
                .first()
                .waitFor()
                .then(() => page.locator('[data-account-chip]').evaluateAll(chips => chips.map(chip => chip.getAttribute('data-account-chip')))),
            ),
            ['codex-team', 'claude-alex'],
          )
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: one dev process, two CLI runs and Chromium.
      90_000,
    )
  })
})

import { assert, describe, it } from '@effect/vitest'
import { fixtureClis } from '@notrecode/cli-testing/fixture-clis'
import type { Page } from '@playwright/test'
import { Effect, FileSystem, Layer, Schema } from 'effect'
import {
  DevSession,
  notreCli,
  platform,
  seeText,
  seeVisible,
  SessionLayer,
  type Viewport,
} from '@notrecode/web-testing'

/**
 * The account cards of the usage popover and their menu on a real page: a right click, a phone's long press and the
 * keyboard open the same account menu as the AI accounts page, with Hide from this list and its Undo. Evidence lands
 * under `plugins/ai-accounts/artifacts/card-menu/` when `NOTRECODE_SCREENSHOTS=1`.
 */

const artifacts = new URL('../artifacts', import.meta.url).pathname

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }
const phone: Viewport = { name: 'phone', width: 390, height: 844, touch: true }

const Accounts = Schema.Array(Schema.Struct({ account: Schema.Struct({ id: Schema.String, displayName: Schema.String, enabled: Schema.Boolean }) }))
const Created = Schema.Struct({ id: Schema.String })
const UsageHiddenSetting = Schema.fromJsonString(Schema.Struct({ value: Schema.Array(Schema.String) }))

const readUsageHidden = (home: string) =>
  notreCli(home, ['config', 'get', 'ai-accounts.usageHidden', '--json']).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(UsageHiddenSetting)),
    Effect.orDie,
  )

const waitFor = (page: Page, selector: string, state: 'visible' | 'hidden' | 'detached' | 'attached' = 'visible', timeout = 10_000) =>
  Effect.promise(() => page.locator(selector).first().waitFor({ state, timeout }))

const boxOf = (page: Page, selector: string) =>
  Effect.promise(async () => {
    const found = await page.locator(selector).first().boundingBox()
    if (found === null) throw new Error(`${selector} is not drawn`)

    return found
  })

/** The three invented accounts, once for the shared server, every account in the bar, and a thread to open. */
const ensureAccounts = Effect.gen(function* () {
  const { invoke } = yield* DevSession
  yield* invoke('config.set', { key: 'ai-accounts.statusBar', value: 'all' })
  const listed = yield* invoke('accounts.list', {}).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Accounts)),
    Effect.orDie,
  )
  const ids = listed.map(view => view.account.id)
  for (const account of [
    { id: 'claude-work', kind: 'claude', displayName: 'Claude Work' },
    { id: 'claude-side', kind: 'claude', displayName: 'Claude Side' },
    { id: 'codex-lab', kind: 'codex', displayName: 'Codex Lab' },
  ] as const) {
    if (!ids.includes(account.id)) yield* invoke('accounts.add', account)
  }
  const thread = yield* invoke('threads.create', { title: 'Account card menu' }).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Created)),
    Effect.orDie,
  )

  return thread.id
})

/** Opens the page on a thread, where the status bar and its account chips are drawn. */
const openOnThread = (viewport: Viewport, thread: string) =>
  Effect.gen(function* () {
    const { openAt } = yield* DevSession
    const page = yield* openAt(viewport, `/?thread=${encodeURIComponent(thread)}`)
    yield* waitFor(page, '#connection[data-status="connected"]', 'attached', 30_000)

    return page
  })

const accountsNow = Effect.gen(function* () {
  const { invoke } = yield* DevSession

  return yield* invoke('accounts.list', {}).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Accounts)),
    Effect.orDie,
  )
})

/** A finger put down on the card and held until the browser's long press opens its menu. */
const longPress = (page: Page, selector: string) =>
  Effect.gen(function* () {
    const box = yield* boxOf(page, selector)
    const point = { x: box.x + box.width / 2, y: box.y + Math.min(28, box.height / 2) }
    const cdp = yield* Effect.acquireRelease(
      Effect.promise(() => page.context().newCDPSession(page)),
      session => Effect.promise(() => session.detach()),
    )
    yield* Effect.promise(() => cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] }))
    yield* waitFor(page, '[data-account-card-menu-for]', 'visible', 8_000)
    yield* Effect.promise(() => cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }))
  })

/** The file's one dev server and browser, with the fixture CLIs that answer the status and quota reads. */
const session = Layer.unwrap(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-account-card-menu-' })
    const clis = yield* fixtureClis({
      root,
      home: root,
      profiles: {
        'claude-work': { loggedIn: true },
        'claude-side': { loggedIn: true },
        'codex-lab': { loggedIn: true },
      },
    })

    return SessionLayer({ script: '[]', artifacts, env: { PATH: `${clis}:${process.env.PATH ?? ''}` } })
  }),
).pipe(Layer.provide(platform))

describe('web: the usage popover account menu', () => {
  it.layer(session, { excludeTestServices: true, timeout: '120 seconds' })(it => {
    it.effect(
      'desktop: right click and keyboard open the card menu, rename, hide with Undo, and remove asks first',
      () =>
        Effect.gen(function* () {
          const { home, paths, pageErrors } = yield* DevSession
          const thread = yield* ensureAccounts
          const page = yield* openOnThread(desktop, thread)
          yield* waitFor(page, '[data-account-chip="claude-work"]', 'visible', 20_000)
          yield* Effect.promise(() => page.locator('[data-account-chip="claude-work"]').click({ timeout: 20_000 }))
          yield* waitFor(page, '[data-account-card="claude-work"]')
          yield* waitFor(page, '[data-part="account-cards"]')

          // 1. Hover the card: its ⋯ shows, and the cards are the desktop shot.
          const menuButton = page.locator('[data-account-card-menu="claude-work"]')
          const before = yield* Effect.promise(() => menuButton.evaluate(element => getComputedStyle(element).opacity))
          assert.strictEqual(before, '0', '⋯ is hidden until the card is hovered')
          yield* Effect.promise(() => page.locator('[data-account-card="claude-work"]').hover())
          yield* Effect.promise(() =>
            page.waitForFunction(
              () => getComputedStyle(document.querySelector('[data-account-card-menu="claude-work"]') ?? document.body).opacity === '1',
              undefined,
              { timeout: 3_000 },
            ),
          )
          const hovered = yield* Effect.promise(() => menuButton.evaluate(element => getComputedStyle(element).opacity))
          assert.strictEqual(hovered, '1', '⋯ shows on the hovered card')
          yield* waitFor(page, '[data-account-card-menu="claude-work"]')
          yield* paths.shoot(page, 'card-menu/desktop-cards.png')

          // 2. Right click: the menu shows, inside the window, and the cards stay.
          yield* Effect.promise(() => page.locator('[data-account-card="claude-work"]').click({ button: 'right' }))
          yield* waitFor(page, '[data-account-card-menu-for="claude-work"]')
          assert.isTrue(yield* Effect.promise(() => page.locator('[data-part="account-cards"]').isVisible()), 'the cards stay open')
          const menuBox = yield* boxOf(page, '[data-account-card-menu-for="claude-work"]')
          assert.isAtLeast(menuBox.x, 0, 'the menu starts inside the window')
          assert.isAtLeast(menuBox.y, 0, 'the menu starts inside the window')
          assert.isAtMost(menuBox.x + menuBox.width, desktop.width, 'the menu ends inside the window')
          assert.isAtMost(menuBox.y + menuBox.height, desktop.height, 'the menu ends inside the window')
          yield* paths.shoot(page, 'card-menu/desktop-menu.png')

          // 3. Escape closes only the menu, giving the focus back to the card's ⋯; a second Escape closes the cards.
          yield* Effect.promise(() => page.keyboard.press('Escape'))
          yield* waitFor(page, '[data-account-card-menu-for="claude-work"]', 'hidden')
          assert.isTrue(yield* Effect.promise(() => page.locator('[data-part="account-cards"]').isVisible()), 'the cards stay open')
          yield* Effect.promise(() =>
            page.waitForFunction(() => document.activeElement?.id === 'account-card-menu-claude-work', undefined, { timeout: 5_000 }),
          )
          yield* Effect.promise(() => page.keyboard.press('Escape'))
          yield* waitFor(page, '[data-part="account-cards"]', 'hidden')

          // 4. Open again, the ⋯ by keyboard, Rename: focus is in the field; Escape cancels, Enter saves.
          yield* Effect.promise(() => page.locator('[data-account-chip="claude-work"]').click())
          yield* waitFor(page, '[data-account-card="claude-work"]')
          yield* waitFor(page, '[data-part="account-cards"]')
          yield* Effect.promise(() => page.locator('[data-account-card-menu="claude-work"]').focus())
          yield* Effect.promise(() => page.keyboard.press('Enter'))
          yield* waitFor(page, '[data-account-card-menu-for="claude-work"]')
          yield* Effect.promise(() => page.locator('[data-account-card-menu-for="claude-work"] [data-menu-item="rename"]').click())
          yield* waitFor(page, '[data-rename="claude-work"]')
          yield* Effect.promise(() =>
            page.waitForFunction(() => document.activeElement?.matches('[data-rename="claude-work"]') === true, undefined, { timeout: 5_000 }),
          )
          const field = page.locator('[data-rename="claude-work"]')
          assert.strictEqual(yield* Effect.promise(() => field.inputValue()), 'Claude Work')
          yield* Effect.promise(() => field.fill('Claude Work Two'))
          yield* Effect.promise(() => page.keyboard.press('Escape'))
          yield* waitFor(page, '[data-rename="claude-work"]', 'detached')
          assert.isTrue(yield* Effect.promise(() => page.locator('[data-part="account-cards"]').isVisible()), 'Escape cancels the rename only')
          yield* seeText(page, '[data-account-card="claude-work"] [data-part="account-card-name"]', 'Claude Work')
          assert.strictEqual(
            (yield* accountsNow).find(view => view.account.id === 'claude-work')?.account.displayName,
            'Claude Work',
          )
          yield* Effect.promise(() => page.locator('[data-account-card-menu="claude-work"]').click())
          yield* waitFor(page, '[data-account-card-menu-for="claude-work"]')
          yield* Effect.promise(() => page.locator('[data-account-card-menu-for="claude-work"] [data-menu-item="rename"]').click())
          yield* waitFor(page, '[data-rename="claude-work"]')
          yield* Effect.promise(() => page.locator('[data-rename="claude-work"]').fill('Claude Work Two'))
          yield* Effect.promise(() => page.keyboard.press('Enter'))
          yield* seeText(page, '[data-account-card="claude-work"] [data-part="account-card-name"]', 'Claude Work Two')
          assert.strictEqual(
            (yield* accountsNow).find(view => view.account.id === 'claude-work')?.account.displayName,
            'Claude Work Two',
          )

          // 5. Hide: the card goes, the line counts it, the toast says it stays on, the setting names it.
          yield* Effect.promise(() => page.locator('[data-account-card="claude-work"]').click({ button: 'right' }))
          yield* waitFor(page, '[data-account-card-menu-for="claude-work"]')
          yield* Effect.promise(() => page.locator('[data-account-card-menu-for="claude-work"] [data-menu-item="hide"]').click())
          yield* waitFor(page, '[data-account-card="claude-work"]', 'detached')
          yield* seeText(page, '[data-part="account-hidden-list"]', '1 hidden')
          yield* seeText(page, '#toast', 'Claude Work Two is hidden from this list. It stays on.')
          yield* seeVisible(page, '#toast-undo')
          assert.isFalse(
            yield* Effect.promise(() => page.locator('#toast').evaluate(element => element.matches(':popover-open'))),
            'a desktop toast stays in its corner',
          )
          yield* Effect.promise(() =>
            page.waitForFunction(
              () => document.activeElement?.matches('[data-part="account-hidden-list"] button') === true,
              undefined,
              { timeout: 5_000 },
            ),
          )
          yield* paths.shoot(page, 'card-menu/desktop-hidden.png')
          // Held while the CLI starts, so the toast stays for its Undo.
          yield* Effect.promise(() => page.locator('#toast').hover())
          const hiddenSetting = yield* readUsageHidden(home)
          assert.include(hiddenSetting.value, 'claude-work', 'the setting names the hidden account')
          assert.isTrue(
            (yield* accountsNow).find(view => view.account.id === 'claude-work')?.account.enabled === true,
            'the account stays on',
          )

          // 6. Undo empties the setting and the card is back when the cards open again.
          yield* Effect.promise(() => page.locator('#toast-undo').click())
          yield* waitFor(page, '#toast', 'detached')
          yield* waitFor(page, '[data-part="account-cards"]', 'hidden')
          yield* Effect.promise(() => page.locator('[data-account-chip="claude-work"]').click())
          yield* waitFor(page, '[data-account-card="claude-work"]', 'visible', 10_000)
          const clearedSetting = yield* readUsageHidden(home)
          assert.deepStrictEqual(clearedSetting.value, [], 'Undo empties the setting')

          // Hiding a second account while one is already hidden keeps the focus on the "2 hidden" line.
          yield* Effect.promise(() => page.locator('[data-account-card="claude-work"]').click({ button: 'right' }))
          yield* waitFor(page, '[data-account-card-menu-for="claude-work"]')
          yield* Effect.promise(() => page.locator('[data-account-card-menu-for="claude-work"] [data-menu-item="hide"]').click())
          yield* waitFor(page, '[data-account-card="claude-work"]', 'detached')
          yield* seeText(page, '[data-part="account-hidden-list"]', '1 hidden')
          yield* Effect.promise(() => page.locator('[data-account-card="claude-side"]').click({ button: 'right' }))
          yield* waitFor(page, '[data-account-card-menu-for="claude-side"]')
          yield* Effect.promise(() => page.locator('[data-account-card-menu-for="claude-side"] [data-menu-item="hide"]').click())
          yield* waitFor(page, '[data-account-card="claude-side"]', 'detached')
          yield* seeText(page, '[data-part="account-hidden-list"]', '2 hidden')
          yield* Effect.promise(() =>
            page.waitForFunction(
              () => document.activeElement?.matches('[data-part="account-hidden-list"] button') === true,
              undefined,
              { timeout: 5_000 },
            ),
          )
          assert.isTrue(
            yield* Effect.promise(() => page.evaluate(() => document.querySelector(':popover-open[role="tooltip"]') === null)),
            'no tooltip is open after a second Hide',
          )
          yield* Effect.promise(() => page.locator('[data-part="account-hidden-list"] button').first().click())
          yield* waitFor(page, '[data-part="account-show-all"]')
          yield* Effect.promise(() => page.locator('[data-part="account-show-all"]').click())
          yield* waitFor(page, '[data-part="account-hidden-list"]', 'detached', 10_000)
          yield* waitFor(page, '[data-account-card="claude-work"]')

          // 7. Remove asks first: cancelling keeps the account.
          yield* Effect.promise(() => page.locator('[data-account-card="claude-side"]').click({ button: 'right' }))
          yield* waitFor(page, '[data-account-card-menu-for="claude-side"]')
          yield* Effect.promise(() => page.locator('[data-account-card-menu-for="claude-side"] [data-menu-item="remove"]').click())
          yield* waitFor(page, '#page-dialog')
          yield* seeText(page, '#page-dialog', 'Remove Claude Side?')
          yield* Effect.promise(() => page.locator('#page-dialog-cancel').click())
          yield* waitFor(page, '#page-dialog', 'hidden')
          assert.isTrue(
            (yield* accountsNow).some(view => view.account.id === 'claude-side'),
            'a cancelled remove keeps the account',
          )
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: one dev server, one browser page, the real CLI twice and the card menu at desktop size.
      120_000,
    )

    it.effect(
      'phone: the card’s ⋯ is a 44 px target, a long press opens the menu, and Hide’s toast stays above the cards',
      () =>
        Effect.gen(function* () {
          const { home, paths, pageErrors } = yield* DevSession
          const thread = yield* ensureAccounts
          const page = yield* openOnThread(phone, thread)
          yield* waitFor(page, '#open-sidebar')
          yield* Effect.promise(() => page.locator('#open-sidebar').first().click({ timeout: 15_000 }))
          yield* waitFor(page, '[data-sidebar="open"]')
          yield* waitFor(page, '[data-account-chip="claude-side"]', 'visible', 20_000)
          yield* Effect.promise(() => page.locator('[data-account-chip="claude-side"]').tap())
          yield* waitFor(page, '[data-account-card="claude-side"]')
          yield* waitFor(page, '[data-part="account-cards"]')

          // 1. The ⋯ is visible without hover and is a 44 px target.
          const target = yield* Effect.promise(() =>
            page.locator('[data-account-card-menu="claude-side"]').evaluate(element => {
              const style = getComputedStyle(element)
              const box = element.getBoundingClientRect()

              return { opacity: style.opacity, width: box.width, height: box.height }
            }),
          )
          assert.strictEqual(target.opacity, '1', '⋯ is shown without hover on a phone')
          assert.isAtLeast(target.width, 44, '⋯ is 44 px wide')
          assert.isAtLeast(target.height, 44, '⋯ is 44 px tall')
          yield* paths.shoot(page, 'card-menu/phone-cards.png')

          // 2. A long press opens the menu; every row is 44 px high and the menu fits in 390 px.
          yield* longPress(page, '[data-account-card="claude-side"]')
          const rows = yield* Effect.promise(() =>
            page
              .locator('[data-account-card-menu-for="claude-side"] [data-menu-item]')
              .evaluateAll(elements => elements.map(element => element.getBoundingClientRect().height)),
          )
          assert.isAtLeast(rows.length, 7, 'every entry of the account menu is drawn')
          for (const height of rows) assert.isAtLeast(height, 44, `a menu row is 44 px high (${height} px)`)
          const menuBox = yield* boxOf(page, '[data-account-card-menu-for="claude-side"]')
          assert.isAtLeast(menuBox.x, 0, 'the menu fits the phone width')
          assert.isAtMost(menuBox.x + menuBox.width, phone.width, 'the menu fits the phone width')
          yield* paths.shoot(page, 'card-menu/phone-menu.png')

          // 3. Hide: the toast draws above the cards with its Undo, the focus stays in the cards, and Undo brings it back.
          yield* Effect.promise(() => page.locator('[data-account-card-menu-for="claude-side"] [data-menu-item="hide"]').tap())
          yield* waitFor(page, '[data-account-card="claude-side"]', 'detached')
          yield* seeText(page, '#toast', 'Claude Side is hidden from this list. It stays on.')
          yield* seeVisible(page, '#toast-undo')
          assert.isTrue(
            yield* Effect.promise(() => page.locator('#toast').evaluate(element => element.matches(':popover-open'))),
            'the toast draws above the cards on a phone',
          )
          yield* Effect.promise(() =>
            page.waitForFunction(
              () => document.activeElement?.matches('[data-part="account-hidden-list"] button') === true,
              undefined,
              { timeout: 5_000 },
            ),
          )
          assert.isTrue(
            yield* Effect.promise(() => page.evaluate(() => document.querySelector(':popover-open[role="tooltip"]') === null)),
            'no tooltip stays open after Hide',
          )
          yield* paths.shoot(page, 'card-menu/phone-hidden.png')
          yield* Effect.promise(() => page.locator('#toast-undo').tap())
          yield* waitFor(page, '#toast', 'detached')
          yield* waitFor(page, '[data-part="account-cards"]', 'hidden')
          if (!(yield* Effect.promise(() => page.locator('[data-account-chip="claude-side"]').isVisible())))
            yield* Effect.promise(() => page.locator('#open-sidebar').first().click({ timeout: 15_000 }))
          yield* Effect.promise(() => page.locator('[data-account-chip="claude-side"]').tap())
          yield* waitFor(page, '[data-account-card="claude-side"]', 'visible', 10_000)
          assert.deepStrictEqual((yield* readUsageHidden(home)).value, [], 'Undo empties the setting')

          // Hiding a second account while one is already hidden keeps the focus on the "2 hidden" line.
          yield* Effect.promise(() => page.locator('[data-account-card-menu="claude-side"]').tap())
          yield* waitFor(page, '[data-account-card-menu-for="claude-side"]')
          yield* Effect.promise(() => page.locator('[data-account-card-menu-for="claude-side"] [data-menu-item="hide"]').tap())
          yield* waitFor(page, '[data-account-card="claude-side"]', 'detached')
          yield* seeText(page, '[data-part="account-hidden-list"]', '1 hidden')
          yield* Effect.promise(() => page.locator('[data-account-card-menu="claude-work"]').tap())
          yield* waitFor(page, '[data-account-card-menu-for="claude-work"]')
          yield* Effect.promise(() => page.locator('[data-account-card-menu-for="claude-work"] [data-menu-item="hide"]').tap())
          yield* waitFor(page, '[data-account-card="claude-work"]', 'detached')
          yield* seeText(page, '[data-part="account-hidden-list"]', '2 hidden')
          yield* Effect.promise(() =>
            page.waitForFunction(
              () => document.activeElement?.matches('[data-part="account-hidden-list"] button') === true,
              undefined,
              { timeout: 5_000 },
            ),
          )
          assert.isTrue(
            yield* Effect.promise(() => page.evaluate(() => document.querySelector(':popover-open[role="tooltip"]') === null)),
            'no tooltip is open after a second Hide',
          )
          yield* Effect.promise(() => page.locator('[data-part="account-hidden-list"] button').first().tap())
          yield* waitFor(page, '[data-part="account-show-all"]')
          yield* Effect.promise(() => page.locator('[data-part="account-show-all"]').tap())
          yield* waitFor(page, '[data-part="account-hidden-list"]', 'detached', 10_000)
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: one dev server, one page of a real browser with a held finger and the card menu at phone size.
      120_000,
    )
  })
})

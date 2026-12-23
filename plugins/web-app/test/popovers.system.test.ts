import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, Path } from 'effect'
import { DevSession, seeAttached, seeGone, seeText, seeVisible, SessionLayer, shootInto, type Viewport } from '@notrecode/web-testing'
import { barRegions, barTriggers, seePopoverContract } from '@notrecode/web-testing/popover-contract'

/**
 * Every popover on the composer and the bars keeps one contract, Radix's and DSH's (owner rounds 17 and 22): it hangs
 * from its trigger, its search (if any) has the focus, a press on the trigger closes it again, a press outside or Escape
 * closes it and gives the focus back to the trigger, opening it moves nothing on the page, and a menu shrinks and scrolls
 * when the window leaves little room. On a phone the picker is DSH's bottom sheet: the whole width, on the bottom edge,
 * 44 px targets and no keyboard raised over it. The walk opens every popover the status bar, the rails and the thread
 * header draw; the Clients chip needs a remote client (`server-clients.system.test.ts` presses it) and the watchers' chip
 * another person (`invite-collab.system.test.ts`), and both run the same `seePopoverContract`.
 *
 * The same page answers an ARIA pass (round 17, item 6): every control has a name, every popup trigger says whether its
 * popup is open, the composer field is its list's combobox and the run state is a live region.
 *
 * One session holds them all. The walk sends the only turn, so it runs last. Screenshots under
 * `apps/web/artifacts/{popovers-r17,popovers-r22,web-thread-ux}/` and `plugins/web-app/artifacts/ai-accounts-add/` with
 * `NOTRECODE_SCREENSHOTS=1`.
 */

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }
/** A laptop window with little room above the composer. */
const short: Viewport = { name: 'desktop', width: 1040, height: 568 }
const phone: Viewport = { name: 'phone', width: 390, height: 844, touch: true }

const box = (page: Page, selector: string) =>
  Effect.promise(() => page.locator(selector).first().boundingBox()).pipe(
    Effect.flatMap(found => (found === null ? Effect.die(new Error(`${selector} is not drawn`)) : Effect.succeed(found))),
  )

/** The focus is back on `selector`, the trigger a closed popover returns it to. */
const seeFocusOn = (page: Page, selector: string, step: string) =>
  Effect.tryPromise(() => page.waitForFunction(found => document.activeElement?.matches(found) === true, selector, { timeout: 5_000 })).pipe(
    Effect.catch(() => Effect.die(new Error(`${step}: the focus is not on ${selector}`))),
  )
/** Closed: the kit keeps a closed popup drawn but hidden, an island leaves the page. */
const seeHidden = (page: Page, selector: string, step: string) =>
  Effect.tryPromise(() => page.locator(selector).waitFor({ state: 'hidden', timeout: 5_000 })).pipe(
    Effect.catch(() => Effect.die(new Error(`${step}: ${selector} stays open`))),
  )
/** A person's press where the control is drawn, whatever layer an open popover put over the page. */
const clickAt = (page: Page, selector: string) =>
  Effect.flatMap(box(page, selector), at => Effect.promise(() => page.mouse.click(at.x + at.width / 2, at.y + at.height / 2)))
/** The popup took the focus: its first row or its search, as a person tabbing in would land (WAI-ARIA menu button). */
const seeFocusIn = (page: Page, selector: string, step: string) =>
  Effect.tryPromise(() => page.waitForFunction(found => document.activeElement?.closest(found) != null, selector, { timeout: 5_000 })).pipe(
    Effect.catch(() => Effect.die(new Error(`${step}: the focus is not in ${selector}`))),
  )
/** A press on the empty page, away from every control. */
const pressOutside = (page: Page) => Effect.promise(() => page.mouse.click(page.viewportSize()!.width / 2, 120))

const focused = (page: Page) => Effect.promise(() => page.evaluate(() => document.activeElement?.id ?? ''))

const mentionMenu = '[role="listbox"][aria-label="Mentions and commands"]'

/** Whether the picker itself is what a person sees at a point, not a pane drawn over it or clipping it. */
const pickerAt = (page: Page, x: number, y: number) =>
  Effect.promise(() => page.evaluate(([px, py]) => document.elementFromPoint(px ?? 0, py ?? 0)?.closest('#model-picker') !== null, [x, y]))

const openPicker = (page: Page) =>
  Effect.gen(function* () {
    yield* Effect.promise(() => page.locator('#model-chip').click())
    yield* seeAttached(page, '#model-picker')
    yield* Effect.promise(() => page.locator('#picker-list [data-value]').first().waitFor({ state: 'visible', timeout: 15_000 }))
  })

/** The controls with no accessible name, and the popup triggers that do not say whether their popup is open. */
const violations = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(() => {
      const visible = (element: Element) => element instanceof HTMLElement && element.offsetParent !== null && element.getClientRects().length > 0
      const named = (element: Element) => {
        const label = element.getAttribute('aria-label')?.trim() ?? ''
        const labelledBy = (element.getAttribute('aria-labelledby') ?? '')
          .split(/\s+/)
          .some(id => (document.getElementById(id)?.textContent?.trim() ?? '') !== '')
        const ownLabel = element instanceof HTMLInputElement && element.labels !== null && element.labels.length > 0
        const text = (element instanceof HTMLElement ? element.innerText : element.textContent)?.trim() ?? ''
        const title = element.getAttribute('title')?.trim() ?? ''
        const placeholder = element.getAttribute('placeholder')?.trim() ?? ''
        return label !== '' || labelledBy || ownLabel || text !== '' || title !== '' || placeholder !== ''
      }
      const describe = (element: Element) =>
        `${element.tagName.toLowerCase()}${element.id === '' ? '' : `#${element.id}`}${element.getAttribute('data-part') === null ? '' : `[data-part=${element.getAttribute('data-part')}]`}`
      const controls = [
        ...document.querySelectorAll(
          'button, a[href], input:not([type="hidden"]), select, textarea, [role="button"], [role="combobox"], [role="tab"], [role="menuitem"], [role="option"], [contenteditable="true"]',
        ),
      ].filter(visible)
      const unnamed = controls.filter(element => !named(element)).map(describe)
      const triggers = [...document.querySelectorAll('[aria-haspopup]:not([aria-haspopup="false"])')].filter(visible)
      const silent = triggers.filter(element => element.getAttribute('aria-expanded') === null).map(describe)
      return { unnamed, silent }
    }),
  )

const send = (page: Page, text: string) =>
  Effect.promise(async () => {
    await page.locator('#message-draft').fill(text)
    await page.locator('#message-draft').press('Enter')
  })

describe('web: one popover contract', () => {
  it.layer(SessionLayer({ script: JSON.stringify([{ text: ['Done.'] }]) }), { excludeTestServices: true, timeout: '90 seconds' })(it => {
    it.effect(
      'the machine menu hangs from its chip, takes the focus, and closes on the chip, Escape or a press outside',
      () =>
        Effect.gen(function* () {
          const { open, pageErrors, paths } = yield* DevSession
          const page = yield* open(desktop)
          // This machine: the menu opens against its chip, not the window's corner (r17-img1).
          const host = '[data-part="start-bar-row"] button[data-start-host]'
          yield* seeVisible(page, host, 15_000)
          yield* clickAt(page, host)
          yield* seeVisible(page, '#thread-start-host-popup')
          yield* seeFocusIn(page, '#thread-start-host-popup', 'the menu opens')
          const chip = yield* box(page, host)
          const menu = yield* box(page, '#thread-start-host-popup')
          assert.isAtMost(Math.abs(menu.y + menu.height - chip.y), 12, `the menu sits on the chip (${menu.y + menu.height} vs ${chip.y})`)
          assert.isAtMost(Math.abs(menu.x - chip.x), 12, `the menu starts at the chip (${menu.x} vs ${chip.x})`)
          yield* paths.shoot(page, 'popovers-r17/desktop-01-host-menu.png')
          yield* clickAt(page, host)
          yield* seeHidden(page, '#thread-start-host-popup', 'the chip closes the menu')
          yield* clickAt(page, host)
          yield* seeFocusIn(page, '#thread-start-host-popup', 'the menu opens again')
          yield* Effect.promise(() => page.keyboard.press('Escape'))
          yield* seeHidden(page, '#thread-start-host-popup', 'Escape closes the menu')
          yield* seeFocusOn(page, host, 'Escape gives the focus back to the chip')
          yield* clickAt(page, host)
          yield* seeFocusIn(page, '#thread-start-host-popup', 'the menu opens a third time')
          yield* pressOutside(page)
          yield* seeHidden(page, '#thread-start-host-popup', 'a press outside closes the menu')

          // A phone's menu is a bottom sheet with 44 px rows.
          const small = yield* open(phone)
          yield* seeVisible(small, host, 15_000)
          yield* clickAt(small, host)
          yield* seeVisible(small, '#thread-start-host-popup')
          const sheet = yield* box(small, '#thread-start-host-popup')
          assert.isAtMost(Math.abs(sheet.y + sheet.height - phone.height), 1, `the sheet sits on the bottom edge (${sheet.y + sheet.height})`)
          assert.isAtLeast((yield* box(small, '[data-host-option]')).height, 44, 'a row is a touch target')
          yield* paths.shoot(small, 'popovers-r17/phone-01-host-menu.png')
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      90_000,
    )

    it.effect(
      'the model picker focuses its search, moves nothing, and closes on its chip, a press outside or Escape',
      () =>
        Effect.gen(function* () {
          const { open, pageErrors, paths } = yield* DevSession
          const page = yield* open(desktop)
          // The chip and the card stay where they were (r17-img3, r17-img4); the page's own late loads may still move
          // the row down, so the check is across the row.
          // A fresh page settles on its composer: the onboarding card shows only while no account can run a turn, and
          // the scripted model this session runs is an account (since the offline demo model became test-only).
          yield* seeVisible(page, '#model-chip', 15_000)
          yield* seeVisible(page, '[data-part="composer-card"]')
          // The chip widens once, when its model's name arrives.
          yield* seeText(page, '#model-chip', 'scripted/default')
          const chipBefore = yield* box(page, '#model-chip')
          const cardBefore = yield* box(page, '[data-part="composer-card"]')
          yield* clickAt(page, '#model-chip')
          yield* seeVisible(page, '#model-picker')
          yield* seeFocusOn(page, '#picker-search', 'the search has the focus')
          const chipAfter = yield* box(page, '#model-chip')
          assert.deepStrictEqual([chipAfter.x, chipAfter.width], [chipBefore.x, chipBefore.width], 'opening the picker moves no chip')
          const cardAfter = yield* box(page, '[data-part="composer-card"]')
          assert.deepStrictEqual(
            [cardAfter.x, cardAfter.width, cardAfter.height],
            [cardBefore.x, cardBefore.width, cardBefore.height],
            'opening the picker moves no card',
          )
          yield* paths.shoot(page, 'popovers-r17/desktop-02-picker.png')
          // A press on the chip closes it (r17-img5), as does one outside; Escape gives the focus back to the chip.
          yield* clickAt(page, '#model-chip')
          yield* seeHidden(page, '#model-picker', 'the chip closes the picker')
          yield* clickAt(page, '#model-chip')
          yield* seeFocusIn(page, '#model-picker', 'the picker opens again')
          yield* pressOutside(page)
          yield* seeHidden(page, '#model-picker', 'a press outside closes the picker')
          yield* clickAt(page, '#model-chip')
          yield* seeFocusIn(page, '#model-picker', 'the picker opens a third time')
          yield* Effect.promise(() => page.keyboard.press('Escape'))
          yield* seeHidden(page, '#model-picker', 'Escape closes the picker')
          yield* seeFocusOn(page, '#model-chip', 'Escape gives the focus back to the chip')
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      90_000,
    )

    it.effect(
      'the composer menu keeps the conversation in sight on a short window and scrolls its rows; a phone keeps it above the field',
      () =>
        Effect.gen(function* () {
          const { open, pageErrors, paths } = yield* DevSession
          for (const viewport of [short, phone]) {
            const page = yield* open(viewport)
            const field = '[data-part="composer-card"] [contenteditable], [data-part="composer-card"] textarea'
            yield* seeVisible(page, field, 15_000)
            yield* clickAt(page, field)
            yield* Effect.promise(() => page.keyboard.type('/'))
            yield* seeAttached(page, '#mentions [data-mention] >> nth=0')
            const menu = yield* box(page, '#mentions')
            const card = yield* box(page, '[data-part="composer-card"]')
            assert.isAtMost(menu.y + menu.height, card.y + 1, 'the menu sits above the card')
            assert.isAtMost(menu.height, viewport.height / 2 + 1, `the menu takes at most half the window (${menu.height} of ${viewport.height})`)
            // However many rows (a home with its skills lists dozens), they scroll inside at most half the window.
            const cap = yield* Effect.promise(() =>
              page.evaluate(() => {
                const list = document.getElementById('mentions')
                return list === null ? Number.NaN : Number.parseFloat(globalThis.getComputedStyle(list).maxHeight)
              }),
            )
            assert.isAtMost(cap, viewport.height / 2 + 1, `the menu's rows scroll past half the window (${cap} of ${viewport.height})`)
            yield* paths.shoot(page, `popovers-r17/${viewport.name}-03-composer-menu.png`)
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      90_000,
    )

    it.effect(
      'is a bottom sheet with 44 px rows and a Close on a phone, and the card popover with its search focused on a desktop',
      () =>
        Effect.gen(function* () {
          const { open, pageErrors, paths } = yield* DevSession

          const small = yield* open(phone)
          yield* Effect.promise(() => small.locator('#model-chip').click())
          yield* seeAttached(small, '#model-picker')
          yield* Effect.promise(() => small.locator('#picker-list [data-value]').first().waitFor({ state: 'visible', timeout: 15_000 }))
          const sheet = yield* box(small, '#model-picker')
          // The whole width, flush with the bottom edge.
          assert.strictEqual(Math.round(sheet.x), 0, 'the sheet starts at the left edge')
          assert.strictEqual(Math.round(sheet.width), phone.width, 'the sheet spans the width')
          assert.isAtMost(Math.abs(sheet.y + sheet.height - phone.height), 1, `the sheet sits on the bottom edge (${sheet.y + sheet.height})`)
          // A thumb's targets: every row, every effort and the Close.
          for (const selector of ['#picker-close', '#picker-efforts [data-effort]', '#picker-list [data-value]']) {
            const heights = yield* Effect.promise(() => small.locator(selector).evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().height)))
            assert.isAbove(heights.length, 0, `${selector} is drawn`)
            for (const height of heights) assert.isAtLeast(height, 44, `${selector} is a 44 px target (${height})`)
          }
          // No keyboard raised over the rows: the search waits for a tap.
          assert.notStrictEqual(yield* focused(small), 'picker-search', 'a touch screen does not focus the search on open')
          yield* paths.shoot(small, 'web-thread-ux/picker-sheet-phone.png')
          // Close, a thumb's way out, is the same close Escape is.
          yield* Effect.promise(() => small.locator('#picker-close').click())
          yield* seeGone(small, '#model-picker')

          const large = yield* open(desktop)
          yield* Effect.promise(() => large.locator('#model-chip').click())
          yield* seeAttached(large, '#model-picker')
          yield* Effect.promise(() => large.locator('#picker-search').waitFor({ state: 'visible', timeout: 15_000 }))
          const popover = yield* box(large, '#model-picker')
          // DSH's two panes, the list and the model's details, side by side and inside the window.
          assert.isAtMost(popover.width, 722, `a desktop draws the two-pane popover (${popover.width} px)`)
          assert.isAtLeast(popover.x, 0, 'the popover starts inside the window')
          yield* seeAttached(large, '#picker-details #picker-efforts')
          assert.isFalse(yield* Effect.promise(() => large.locator('#picker-close').isVisible()), 'a desktop draws no sheet head')
          assert.strictEqual(yield* focused(large), 'picker-search', 'a desktop focuses the search')
          yield* paths.shoot(large, 'web-thread-ux/picker-sheet-desktop.png')
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      90_000,
    )

    it.effect(
      'opens upward from the chip inside the window, unclipped and off the composer, on a short desktop; a phone keeps its sheet',
      () =>
        Effect.gen(function* () {
          const { open, pageErrors } = yield* DevSession
          const path = yield* Path.Path
          const shoot = shootInto({ directory: path.resolve(import.meta.dirname, '..', 'artifacts/ai-accounts-add') })

          const page = yield* open(short)
          yield* openPicker(page)
          const picker = yield* box(page, '#model-picker')
          const chip = yield* box(page, '#model-chip')
          const card = yield* box(page, '[data-part="composer-card"]')
          assert.isAtLeast(picker.y, 0, `the picker starts inside the window (${picker.y})`)
          assert.isAtMost(picker.x + picker.width, short.width, 'the picker ends inside the window')
          assert.isAtMost(picker.y + picker.height, chip.y, `the picker opens above its chip (${picker.y + picker.height} > ${chip.y})`)
          assert.isAbove(picker.y + picker.height, card.y, 'the picker hangs from the chip, not from the top of the composer card')
          assert.isAtMost(Math.abs(picker.x + picker.width - (chip.x + chip.width)), 1, 'the picker is right-aligned to its chip')
          // Nothing clips or covers it: its top corners and the search are the picker itself.
          for (const [x, y] of [
            [picker.x + 6, picker.y + 6],
            [picker.x + picker.width - 6, picker.y + 6],
            [picker.x + picker.width / 2, picker.y + picker.height - 6],
          ] as const)
            assert.isTrue(yield* pickerAt(page, x, y), `the picker is visible at ${Math.round(x)},${Math.round(y)}`)
          yield* shoot(page, 'picker-desktop-01-anchored.png')

          // The `+` menu hangs from its `+` the same way, not from the top of the composer card.
          yield* Effect.promise(() => page.keyboard.press('Escape'))
          yield* Effect.promise(() => page.locator('#model-picker').waitFor({ state: 'detached', timeout: 5_000 }))
          yield* Effect.promise(() => page.locator('[data-context-island="plus"] button').click())
          yield* Effect.promise(() => page.locator(`${mentionMenu} [data-mention]`).first().waitFor({ state: 'visible', timeout: 15_000 }))
          const plus = yield* box(page, '[data-context-island="plus"] button')
          const menu = yield* box(page, mentionMenu)
          assert.isAtMost(menu.y + menu.height, plus.y, `the + menu opens above its button (${menu.y + menu.height} > ${plus.y})`)
          assert.isAbove(menu.y + menu.height, card.y, 'the + menu hangs from its button, not from the top of the composer card')

          const small = yield* open(phone)
          yield* openPicker(small)
          const sheet = yield* box(small, '#model-picker')
          assert.strictEqual(Math.round(sheet.x), 0, 'the sheet starts at the left edge')
          assert.strictEqual(Math.round(sheet.width), phone.width, 'the sheet spans the width')
          assert.isAtMost(Math.abs(sheet.y + sheet.height - phone.height), 1, `the sheet sits on the bottom edge (${sheet.y + sheet.height})`)
          assert.isTrue(yield* pickerAt(small, sheet.x + sheet.width / 2, sheet.y + 8), 'the sheet is drawn over the page')
          yield* shoot(small, 'picker-phone-01-sheet.png')
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      90_000,
    )

    it.effect(
      'names every control, says whether each popup is open, announces the composer list and the run state',
      () =>
        Effect.gen(function* () {
          const { open, pageErrors } = yield* DevSession
          const page = yield* open(desktop)
          const field = '[data-part="composer-card"] [contenteditable]'
          yield* seeVisible(page, field, 15_000)
          yield* seeVisible(page, '[data-part="start-bar-row"] button[data-start-host]', 15_000)
          const closed = yield* violations(page)
          assert.deepStrictEqual(closed, { unnamed: [], silent: [] }, 'the thread page')

          // The composer's list: the field is its combobox.
          yield* Effect.promise(() => page.locator(field).first().click())
          yield* Effect.promise(() => page.keyboard.type('/'))
          yield* seeAttached(page, '#mentions [data-mention] >> nth=0')
          const combobox = yield* Effect.promise(() =>
            page.evaluate(selector => {
              const element = document.querySelector(selector)
              const active = document.getElementById(element?.getAttribute('aria-activedescendant') ?? '')
              return {
                role: element?.getAttribute('role') ?? null,
                expanded: element?.getAttribute('aria-expanded') ?? null,
                controls: element?.getAttribute('aria-controls') ?? null,
                active: active?.getAttribute('data-active') ?? null,
              }
            }, field),
          )
          assert.deepStrictEqual(
            combobox,
            { role: 'combobox', expanded: 'true', controls: 'mentions', active: 'true' },
            'the composer field is the list’s combobox',
          )
          const opened = yield* violations(page)
          assert.deepStrictEqual(opened, { unnamed: [], silent: [] }, 'with the composer list open')
          yield* Effect.promise(() => page.keyboard.press('Escape'))
          yield* Effect.tryPromise(() =>
            page.waitForFunction(selector => document.querySelector(selector)?.getAttribute('aria-expanded') === 'false', field, { timeout: 5_000 }),
          ).pipe(Effect.catch(() => Effect.die(new Error('the field does not say its list closed'))))

          // The run state reads out a turn starting and ending.
          const live = yield* Effect.promise(() => page.evaluate(() => document.getElementById('run-state')?.closest('[aria-live], [role="status"]') !== null))
          assert.isTrue(live, 'the run state is a live region')
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      90_000,
    )

    it.effect(
      'each status-bar, rail and header popover closes on a press outside and on Escape, which gives the focus back',
      () =>
        Effect.gen(function* () {
          const { open, pageErrors, paths } = yield* DevSession
          const page = yield* open(desktop)
          yield* seeVisible(page, '#message-draft', 15_000)
          yield* send(page, 'Walk the popovers.')
          yield* seeText(page, '#messages', 'Done.')
          // The keep-awake chip stands in the status bar only while a turn runs: listed before the turn ends, it is gone
          // by the time the walk reaches it.
          yield* seeAttached(page, '#run-state[data-state="completed"]')
          yield* seeGone(page, '#keep-awake-chip')
          // The bars fill in as the plugins' UI loads: walk them once the page has settled.
          yield* seeVisible(page, '#thread-search', 15_000)
          yield* Effect.promise(() => page.waitForLoadState('networkidle'))

          const triggers = yield* barTriggers(page, barRegions)
          const names = triggers.map(entry => entry.name)
          assert.isAtLeast(triggers.length, 3, `the bars draw popovers to walk: ${names.join(', ')}`)
          for (const entry of triggers) yield* seePopoverContract({ page, trigger: entry.trigger, name: entry.name })
          yield* paths.shoot(page, 'popovers-r22/desktop-01-walked.png')
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      120_000,
    )
  })
})

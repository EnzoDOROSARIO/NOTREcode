import { expect, type Locator, type Page } from '@playwright/test'
import { Effect } from 'effect'

/**
 * The one popover contract (golden rule 15, owner rounds 17 and 22): a popover a trigger opens closes on a press
 * outside it and on Escape, and Escape gives the focus back to its trigger. Shared by the walk over every status-bar,
 * rail and header popover (`bar-popovers.system.test.ts`) and the tests that need a state the walk cannot reach (a remote
 * client in `server-clients.system.test.ts`).
 */

const step = <A>(name: string, run: () => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: cause => (cause instanceof Error ? cause.message : String(cause)) }).pipe(
    Effect.catch(reason => Effect.die(new Error(`${name}: ${reason}`))),
  )

const expanded = (trigger: Locator, value: 'true' | 'false', name: string) =>
  step(name, () => expect(trigger).toHaveAttribute('aria-expanded', value, { timeout: 5_000 }))

/**
 * A point on the page no control, popover or dialog covers while the popover is open: a press there is a person
 * clicking away, never a press on something that would open or run another thing.
 */
const emptyPoint = (page: Page, name: string) =>
  step('find an empty spot', () =>
    page.evaluate(() => {
      const busy = [
        'button, a[href], input, textarea, select, summary, label, dialog, [popover], [contenteditable="true"]',
        '[role="button"], [role="menu"], [role="menuitem"], [role="dialog"], [role="listbox"], [role="option"], [role="tab"]',
        '[role="separator"], [role="switch"], [data-wb-rail], [draggable="true"]',
      ].join(', ')
      const { innerWidth: width, innerHeight: height } = globalThis
      // From the middle of the window outwards: where a person clicks away, far from the bars the trigger sits in.
      for (let ring = 0; ring < Math.max(width, height) / 2; ring += 24)
        for (const [dx, dy] of [
          [0, 0],
          [ring, 0],
          [-ring, 0],
          [0, ring],
          [0, -ring],
          [ring, ring],
          [-ring, -ring],
          [ring, -ring],
          [-ring, ring],
        ]) {
          const x = Math.round(width / 2 + (dx ?? 0))
          const y = Math.round(height / 2 + (dy ?? 0))
          if (x < 0 || y < 0 || x >= width || y >= height) continue
          // The kit's Menu lays a transparent blocker over the page while it is open, and a press on it is the press
          // outside it exists to catch: what counts is the page under it.
          const hit = document.elementsFromPoint(x, y).find(element => !element.matches('[data-menu-blocker]')) ?? null
          if (hit !== null && hit.closest(busy) === null) return { x, y, hit: hit.outerHTML.slice(0, 120) }
        }
      return null
    }),
  ).pipe(Effect.flatMap(point => (point === null ? Effect.die(new Error(`${name}: no empty spot to press outside the popover`)) : Effect.succeed(point))))

/**
 * The open popover drawn and its listeners started: the popup its trigger controls on screen (a lazy one arrives with
 * its chunk), then two frames.
 */
const settled = (page: Page, trigger: Locator, name: string) =>
  step(`${name}: let the open settle`, async () => {
    const controls = await trigger.getAttribute('aria-controls')
    // The kit's top-layer portal is a 0×0 box: the popup inside it is what shows.
    if (controls !== null && controls !== '')
      await page.waitForFunction(
        id => {
          const popup = document.getElementById(id)
          return popup !== null && [popup, ...popup.querySelectorAll('*')].some(element => element.getBoundingClientRect().width > 0)
        },
        controls,
        { timeout: 10_000 },
      )
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(undefined)))))
  })

const pressTrigger = (trigger: Locator) => step('press the trigger', () => trigger.click())

/**
 * Opens the popover `trigger` controls, then checks a press outside and Escape each close it, the latter giving the focus
 * back; a modal dialog is checked for Escape alone.
 */
export const seePopoverContract = (options: { readonly page: Page; readonly trigger: Locator; readonly name: string }) =>
  Effect.gen(function* () {
    const { page, trigger, name } = options
    yield* pressTrigger(trigger)
    yield* expanded(trigger, 'true', `${name}: the trigger opens it`)
    yield* settled(page, trigger, name)
    // A modal dialog (Settings as an overlay) covers the page: nothing is outside it to press, Escape is its way out.
    const modal = yield* step(`${name}: is it modal`, () =>
      page.evaluate(() => [...document.querySelectorAll('dialog:modal, [aria-modal="true"]')].some(found => found.getBoundingClientRect().width > 0)),
    )
    if (!modal) {
      const outside = yield* emptyPoint(page, name)
      yield* step(`${name}: press outside`, () => page.mouse.click(outside.x, outside.y))
      yield* expanded(trigger, 'false', `${name}: a press outside at ${outside.x},${outside.y} (${outside.hit}) closes it`)
      yield* pressTrigger(trigger)
      yield* expanded(trigger, 'true', `${name}: the trigger opens it again`)
      yield* settled(page, trigger, name)
    }
    yield* step(`${name}: Escape`, () => page.keyboard.press('Escape'))
    yield* expanded(trigger, 'false', `${name}: Escape closes it`)
    yield* step(`${name}: Escape gives the focus back to the trigger`, () =>
      expect(trigger)
        .toBeFocused({ timeout: 3_000 })
        .catch(() =>
          page
            .evaluate(() => document.activeElement?.outerHTML.slice(0, 160) ?? 'nothing')
            .then(elsewhere => Promise.reject(new Error(`the focus is on ${elsewhere}`))),
        ),
    )
  })

/** The regions whose popovers keep the contract: the status bar, both rails and every thread header. */
export const barRegions = ['[data-statusbar]', '[data-wb-rail]', '[data-wb-center] header'] as const

/**
 * Every popover trigger drawn in `regions` now, as a locator that finds it again after a re-render: its id, else its
 * region and accessible name. A trigger is a visible button that says it opens a popup.
 */
export const barTriggers = (page: Page, regions: ReadonlyArray<string>) =>
  step('list the popover triggers', () =>
    page.evaluate(within => {
      const found: Array<{ readonly id: string; readonly region: string; readonly name: string }> = []
      for (const region of within)
        for (const button of document.querySelectorAll<HTMLElement>(
          `${region} button[aria-expanded], ${region} button[aria-haspopup]:not([aria-haspopup="false"])`,
        )) {
          const box = button.getBoundingClientRect()
          if (box.width === 0 || box.height === 0) continue
          const name = button.getAttribute('aria-label') ?? button.textContent?.trim() ?? ''
          if (!found.some(entry => (button.id !== '' && entry.id === button.id) || (entry.region === region && entry.name === name)))
            found.push({ id: button.id, region, name })
        }
      return found
    }, regions),
  ).pipe(
    Effect.map(found =>
      found.map(entry => ({
        name: entry.name === '' ? entry.id : entry.name,
        trigger:
          entry.id === '' ? page.locator(entry.region).getByRole('button', { name: entry.name, exact: true }).first() : page.locator(`[id="${entry.id}"]`),
      })),
    ),
  )

import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { openSession, platform, type Viewport } from './dev-session.ts'

/**
 * Shared drafts in the web app (plans/17 DR1, plans/14 VT18): a `draft` panel opens, edits and follows one draft live;
 * two pages (two people) typing at once converge on the same text, each keeps its own typing in order (no lost or
 * reordered characters while the other's edits arrive), and a remote insert before the caret moves the caret along
 * instead of making it jump. Desktop and phone, light and dark.
 */
const lightDesktop: Viewport = { name: 'desktop-light', width: 1280, height: 800, colorScheme: 'light' }
const darkDesktop: Viewport = { name: 'desktop-dark', width: 1280, height: 800, colorScheme: 'dark' }
const phone = { width: 390, height: 844 }
const script = JSON.stringify([{ text: ['Plan: split the parser, then add the tests.'] }])

const field = '[data-draft] textarea[data-draft-text]'
const ready = (page: Page) => Effect.promise(() => page.locator('#thread-view [data-wb-root]:not([data-wb-loading])').waitFor({ timeout: 0 }))

/** Opens the draft kind from the thread group's menu: the picker, until a draft is chosen. */
const openDraftPanel = (page: Page) =>
  Effect.promise(async () => {
    await page.locator('[data-wb-group]:has([data-thread-panel]) [data-wb-menu]').first().click()
    await page.locator('[data-wb-open-kind="draft"]').first().click()
    await page.locator('[data-draft-picker]').waitFor({ timeout: 0 })
  })

const live = (page: Page) => Effect.promise(() => page.locator('[data-draft-status="live"]').waitFor({ timeout: 0 }))
const valueOf = (page: Page) => Effect.promise(() => page.locator(field).inputValue())

/** Both fields hold the same text, with every given piece in it. */
const converged = (pages: ReadonlyArray<Page>, pieces: ReadonlyArray<string>) =>
  Effect.forEach(pages, page =>
    Effect.promise(() =>
      page.waitForFunction(
        ([selector, wanted]) => {
          const value = document.querySelector<HTMLTextAreaElement>(selector)?.value ?? ''
          return wanted.every(piece => value.includes(piece))
        },
        [field, pieces] as const,
        { timeout: 0 },
      ),
    ),
  )

describe('shared drafts', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'two pages edit one draft at once and converge, with the caret kept in place',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(script, { env: { MAOCODE_WEB_ENABLE: 'drafts' } })
          const alice = yield* open(lightDesktop)
          yield* ready(alice)
          yield* openDraftPanel(alice)
          yield* paths.shoot(alice, 'drafts/desktop-light-01-picker.png')
          yield* Effect.promise(() => alice.locator('#draft-new').click())
          yield* live(alice)
          const draftId = yield* Effect.promise(async () => (await alice.locator('[data-draft]').getAttribute('data-draft')) ?? '')
          assert.match(draftId, /^[0-9a-f-]{36}$/)

          const bob = yield* open(darkDesktop)
          yield* ready(bob)
          yield* openDraftPanel(bob)
          yield* Effect.promise(() => bob.locator(`[data-draft-pick="${draftId}"]`).click())
          yield* live(bob)

          // Both type at a normal pace (40 ms a key) at the same time, at the end of the text.
          const aliceText = 'Alice writes the plan first. '
          const bobText = 'Bob adds the tests. '
          yield* Effect.all(
            [
              Effect.promise(async () => {
                await alice.locator(field).click()
                await alice.keyboard.type(aliceText, { delay: 40 })
              }),
              Effect.promise(async () => {
                await bob.locator(field).click()
                await bob.keyboard.type(bobText, { delay: 40 })
              }),
            ],
            { concurrency: 'unbounded' },
          )
          yield* converged([alice, bob], [aliceText, bobText])
          const [first, second] = [yield* valueOf(alice), yield* valueOf(bob)]
          assert.strictEqual(first, second, 'both pages hold the same text')
          assert.strictEqual(first.length, aliceText.length + bobText.length, 'nothing lost, nothing twice')
          yield* paths.shoot(alice, 'drafts/desktop-light-02-converged.png')
          yield* paths.shoot(bob, 'drafts/desktop-dark-02-converged.png')

          // Alice's caret sits after "Alice"; Bob inserts at the very start: her caret moves with her word.
          const anchor = first.indexOf('Alice') + 'Alice'.length
          yield* Effect.promise(() => alice.locator(field).evaluate((element: HTMLTextAreaElement, at) => element.setSelectionRange(at, at), anchor))
          yield* Effect.promise(async () => {
            await bob.locator(field).evaluate((element: HTMLTextAreaElement) => element.setSelectionRange(0, 0))
            await bob.keyboard.type('Draft: ', { delay: 40 })
          })
          yield* converged([alice], ['Draft: '])
          const caret = yield* Effect.promise(() =>
            alice.locator(field).evaluate((element: HTMLTextAreaElement) => ({ start: element.selectionStart, focused: document.activeElement === element })),
          )
          assert.isTrue(caret.focused, 'the field keeps focus through a remote edit')
          assert.strictEqual(caret.start, anchor + 'Draft: '.length, 'the caret moved with the text before it')
          // And typing there lands where the caret is.
          yield* Effect.promise(() => alice.keyboard.type(' (Ally)', { delay: 40 }))
          yield* converged([alice, bob], ['Alice (Ally) writes'])

          // A third page opening the draft later gets the converged text from the server's snapshot.
          const carol = yield* open(lightDesktop)
          yield* ready(carol)
          yield* openDraftPanel(carol)
          yield* Effect.promise(() => carol.locator(`[data-draft-pick="${draftId}"]`).click())
          yield* live(carol)
          yield* converged([carol], ['Alice (Ally) writes'])
          assert.strictEqual(yield* valueOf(carol), yield* valueOf(alice))
          yield* Effect.promise(() => carol.close())

          // "Share as draft" on an agent message: a new draft from its text opens beside the thread.
          yield* Effect.promise(async () => {
            await alice.locator(`[data-wb-tab]:has-text("New thread")`).first().click()
            await alice.locator('#message-draft').fill('Plan the parser work')
            await alice.locator('#message-draft').press('Enter')
            await alice.getByText('Plan: split the parser, then add the tests.').first().waitFor({ timeout: 0 })
            await alice.locator('[data-turn="agent"] [data-part="share-draft"]').first().click()
            await alice.locator('[data-draft-status="live"]').waitFor({ timeout: 0 })
          })
          yield* converged([alice], ['Plan: split the parser, then add the tests.'])
          yield* paths.shoot(alice, 'drafts/desktop-light-04-shared-message.png')

          // Phone: the same panel, one at a time.
          yield* Effect.promise(() => alice.setViewportSize(phone))
          yield* Effect.promise(() => bob.setViewportSize(phone))
          yield* Effect.forEach([alice, bob], page => Effect.promise(() => page.locator('[data-wb-root][data-phone]').waitFor()))
          yield* Effect.forEach([alice, bob], page =>
            Effect.promise(async () => {
              const draftSwitch = page.locator(`[data-wb-switch]:has-text("Draft")`)
              if ((await draftSwitch.count()) > 0) await draftSwitch.first().click()
              await page.locator(field).waitFor()
            }),
          )
          const box = yield* Effect.promise(() => alice.locator(field).boundingBox())
          assert.isAtMost((box?.x ?? 0) + (box?.width ?? 0), phone.width, 'the field fits the phone')
          yield* paths.shoot(alice, 'drafts/phone-light-03-editor.png')
          yield* paths.shoot(bob, 'drafts/phone-dark-03-editor.png')
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }),
      // Justified: one dev process, Chromium, two pages typing ~60 keys each at 40 ms, a third page, one scripted turn.
      90_000,
    )
  })
})

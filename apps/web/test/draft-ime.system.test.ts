import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { openSession, platform, type Viewport } from './dev-session.ts'

/**
 * A shared draft under an IME (plans/17 DR1): composition is *driven*, not only guarded in code. Alice composes a
 * Japanese word with the input method (`Input.imeSetComposition`, then `Input.insertText` to commit) while Bob types at
 * the same spot. What must hold: 1. no partial composition text ever reaches the shared document or the other page; 2.
 * the committed word arrives once, next to Bob's text, which the composition must not swallow; 3. each caret stays with
 * its own text — Alice's after her word, Bob's after his letters. Desktop light and dark, then both pages on a phone.
 */
const lightDesktop: Viewport = { name: 'desktop-light', width: 1280, height: 800, colorScheme: 'light' }
const darkDesktop: Viewport = { name: 'desktop-dark', width: 1280, height: 800, colorScheme: 'dark' }
const phone = { width: 390, height: 844 }
const script = JSON.stringify([{ text: ['ok'] }])

/** What Alice types on the keyboard, then composes at the end of: 17 characters, so a leaked composition shows up. */
const base = 'Plan the parser. '
/** The composition's intermediate texts, none of which is a document edit. */
const composingWord = 'にほん'
const composing = ['に', 'にほ', composingWord]
/** What the input method commits: one word, two characters. */
const committed = '日本'
/** What Bob types at the same spot, on his own keyboard, while Alice's composition is open. */
const bobText = 'Bob.'

const field = '[data-draft] textarea[data-draft-text]'
const ready = (page: Page) => Effect.promise(() => page.locator('#thread-view [data-wb-root]:not([data-wb-loading])').waitFor({ timeout: 0 }))

/** Opens the draft kind from the thread group's menu: the picker, which reads the drafts from the server as it mounts. */
const openDraftPanel = (page: Page) =>
  Effect.promise(async () => {
    await page.locator('[data-wb-group]:has([data-thread-panel]) [data-wb-menu]').first().click()
    await page.locator('[data-wb-open-kind="draft"]').first().click()
    await page.locator('[data-draft-picker]').waitFor({ timeout: 0 })
  })

const live = (page: Page) => Effect.promise(() => page.locator('[data-draft-status="live"]').waitFor({ timeout: 0 }))
const valueOf = (page: Page) => Effect.promise(() => page.locator(field).inputValue())
const caretOf = (page: Page) =>
  Effect.promise(() =>
    page.locator(field).evaluate((element: HTMLTextAreaElement) => ({ start: element.selectionStart, focused: document.activeElement === element })),
  )

/** The document's `characters` as the server holds them: a fresh `drafts.list` this picker runs as it mounts. */
const serverCharacters = (page: Page, draftId: string) =>
  Effect.promise(async () => {
    const row = page.locator(`[data-draft-pick="${draftId}"]`)
    await row.waitFor({ timeout: 0 })
    const digits = /(\d+) chars/u.exec(await row.innerText())
    assert.isNotNull(digits, 'the picker row names the draft length')
    return Number(digits[1])
  })

/** Waits until both fields hold every piece, then returns both texts. */
const converged = (pages: ReadonlyArray<Page>, pieces: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    yield* Effect.forEach(pages, page =>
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
    return yield* Effect.forEach(pages, valueOf)
  })

const occurrences = (text: string, piece: string) => text.split(piece).length - 1

/** One fresh look at the shared document: the picker this page mounts lists the drafts the server holds right now. */
const openDraftPanelThenRead = (page: Page, draftId: string) =>
  Effect.gen(function* () {
    yield* openDraftPanel(page)
    const characters = yield* serverCharacters(page, draftId)
    yield* Effect.promise(() => page.close())
    return characters
  })

describe('shared drafts under an IME', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'a composition stays on the composing page, and its committed word arrives once',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(script, { env: { MAOCODE_WEB_ENABLE: 'drafts' } })
          const alice = yield* open(lightDesktop)
          yield* ready(alice)
          yield* openDraftPanel(alice)
          yield* Effect.promise(() => alice.locator('#draft-new').click())
          yield* live(alice)
          const draftId = yield* Effect.promise(async () => (await alice.locator('[data-draft]').getAttribute('data-draft')) ?? '')

          const bob = yield* open(darkDesktop)
          yield* ready(bob)
          yield* openDraftPanel(bob)
          yield* Effect.promise(() => bob.locator(`[data-draft-pick="${draftId}"]`).click())
          yield* live(bob)
          // A third page, booted but with no panel open: its picker reads the server's draft only when asked below.
          const carol = yield* open(lightDesktop)
          yield* ready(carol)

          yield* Effect.promise(async () => {
            await alice.locator(field).click()
            await alice.keyboard.type(base, { delay: 20 })
          })
          yield* converged([alice, bob], [base])

          // Alice composes にほん with the input method; the composition stays open (no commit) for the whole check.
          const cdp = yield* Effect.promise(() => alice.context().newCDPSession(alice))
          yield* Effect.promise(() =>
            alice.locator(field).evaluate((element: HTMLTextAreaElement) => element.setSelectionRange(element.value.length, element.value.length)),
          )
          for (const text of composing) {
            yield* Effect.promise(() => cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length }))
          }

          // The composing page shows the word in progress.
          yield* converged([alice], [composingWord])
          assert.strictEqual(yield* valueOf(alice), base + composingWord, 'the composer shows the composition in progress')
          // The shared document does not: a fresh read of it (a picker mounting on the third page) still holds the base.
          const seen = yield* openDraftPanelThenRead(carol, draftId)
          assert.strictEqual(seen, base.length, 'the composition is not a draft edit: the shared document gained nothing')

          // Bob types at the same spot, his own keyboard, while the composition is open.
          yield* Effect.promise(async () => {
            await bob.locator(field).click()
            await bob.locator(field).evaluate((element: HTMLTextAreaElement) => element.setSelectionRange(element.value.length, element.value.length))
            await bob.keyboard.type(bobText, { delay: 20 })
          })
          yield* converged([bob], [bobText])
          assert.strictEqual(yield* valueOf(bob), base + bobText, 'Bob sees his own letters and none of the composition')
          assert.strictEqual(yield* valueOf(alice), base + composingWord, 'the composing field is not rewritten under the composition')

          // The input method commits the word.
          yield* Effect.promise(() => cdp.send('Input.insertText', { text: committed }))
          const [aliceText = '', bobTextAfter = ''] = yield* converged([alice, bob], [committed, bobText])
          assert.strictEqual(aliceText, bobTextAfter, 'both pages hold the same text once the word is committed')
          assert.strictEqual(occurrences(aliceText, committed), 1, 'the committed word arrives once')
          assert.strictEqual(occurrences(aliceText, bobText), 1, "the other person's letters survive the commit")
          assert.strictEqual(aliceText, base + committed + bobText, 'the word lands where the composition began, before the letters typed there meanwhile')
          assert.notInclude(aliceText, 'に', 'no part of the composition stays in the shared text')

          // Carets stay with their text: Alice's after her word, Bob's after his letters.
          const aliceCaret = yield* caretOf(alice)
          assert.isTrue(aliceCaret.focused, 'the composing field keeps focus through the commit')
          assert.strictEqual(aliceCaret.start, aliceText.indexOf(committed) + committed.length, "Alice's caret sits after her word")
          const bobCaret = yield* caretOf(bob)
          assert.strictEqual(bobCaret.start, aliceText.indexOf(bobText) + bobText.length, "Bob's caret sits after his letters")
          yield* paths.shoot(alice, 'drafts/ime-desktop-light-01-committed.png')
          yield* paths.shoot(bob, 'drafts/ime-desktop-dark-01-committed.png')

          // Phone: the same draft on a 390 px screen, the composition's result in both.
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
          assert.strictEqual(yield* valueOf(alice), aliceText, 'the phone shows the same text')
          yield* paths.shoot(alice, 'drafts/ime-phone-light-02-committed.png')
          yield* paths.shoot(bob, 'drafts/ime-phone-dark-02-committed.png')
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }),
      // Justified: one dev process, Chromium, three pages, two contributors typing ~21 keys, an IME composition, and phone
      // viewports at the end.
      120_000,
    )
  })
})

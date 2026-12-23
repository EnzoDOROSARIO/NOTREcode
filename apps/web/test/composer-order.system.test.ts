import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Context, Effect, FileSystem, Layer } from 'effect'
import { composerValue, openSession, platform, pressKey, seeAttached, seeText, type Viewport } from '@notrecode/web-testing'

/**
 * Where the composer sits in the document: first on the new-thread page, so Tab reaches the draft before the first-run
 * card (R13-N); after the timeline once the thread has messages, as Slack's and Linear's composers follow what they
 * answer, with a "Jump to composer" skip link (GitHub's "Skip to content") at the top. Sending the first message moves
 * it and keeps the field itself: its focus, the words typed while the thread is created, the caret and Undo. Screenshots under `apps/web/artifacts/polish/pp12-order/`.
 *
 * Enter, a letter and Enter again with no draw between them, as a page that was busy hands over the keys it kept, send two
 * messages, each once: a message sent twice costs a whole extra turn.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

/** One turn per viewport and up to three per double Enter. All alike, so a case that fails leaves the next one no other answer. */
const answers = Array.from({ length: viewports.length + 6 }, () => 'Reply.')

/** One server and Chromium for the file. */
class Session extends Context.Service<Session, Effect.Success<ReturnType<typeof openSession>>>()('test/ComposerOrderSession') {}
const session = Layer.effect(Session, openSession(JSON.stringify(answers.map(text => ({ text: [text] }))))).pipe(Layer.provideMerge(platform))

/** Whether the composer card comes after the timeline's scroll column in the document. */
const composerAfterTimeline = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(() => {
      const scroll = document.querySelector('[id$="thread-scroll"]')
      const card = document.querySelector('[data-part="composer-card"]')
      if (scroll === null || card === null) return null
      return Boolean(scroll.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING)
    }),
  )

const focusInDraft = (page: Page) => Effect.promise(() => page.evaluate(() => document.activeElement?.closest('[id$="message-draft"]') != null))

/** What the person's own messages say, oldest first, without the marks around them. */
const sentTexts = (page: Page) =>
  Effect.promise(() => page.locator('#messages [data-turn="user"] [data-part="message-text"]').allInnerTexts()).pipe(
    Effect.map(texts => texts.map(text => text.trim())),
  )

/**
 * Waits until `total` messages of the person are drawn, the last one is answered, and nothing runs or waits in the queue.
 * How many turns that took is the server's choice: a message that reaches a running turn is answered by that turn.
 */
const seeAllAnswered = (page: Page, total: number) =>
  Effect.promise(() =>
    page.waitForFunction(
      expected => {
        const turns = [...document.querySelectorAll<HTMLElement>('#messages [data-turn="user"], #messages [data-turn="agent"]')]
        const last = turns.at(-1)
        const running = [...document.querySelectorAll('[data-part="composer-card"] button')].some(button => button.textContent?.trim() === 'Stop')
        return (
          turns.filter(turn => turn.dataset['turn'] === 'user').length >= expected &&
          last?.dataset['turn'] === 'agent' &&
          last.textContent?.includes('Reply.') === true &&
          !running &&
          document.querySelector('[data-part="queue-list"]') === null
        )
      },
      total,
      { timeout: 45_000 },
    ),
  )

const enter = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' }
const letterX = { key: 'x', code: 'KeyX', windowsVirtualKeyCode: 88, text: 'x' }

/**
 * Three key strokes the browser takes while one long task holds the page, so the page hears them back to back. Sent as
 * raw input: `keyboard.press` waits for the busy page between strokes, and overlapping presses turn the second Enter
 * into an auto-repeat.
 */
const keysWhileBusy = (page: Page) =>
  Effect.promise(async () => {
    const input = await page.context().newCDPSession(page)
    await page.evaluate(() => {
      document.addEventListener(
        'keydown',
        event => {
          document.documentElement.dataset['heard'] = `${document.documentElement.dataset['heard'] ?? ''}${event.key}${event.repeat ? ' again' : ''} `
          document.documentElement.dataset['lastPressed'] = String(event.timeStamp)
        },
        { capture: true },
      )
      // oxlint-disable-next-line notrecode/no-wall-clock-in-tests -- the blocked main thread is the subject: the keys must reach a page that cannot draw, and a page waiting on a signal could
      setTimeout(() => {
        const until = performance.now() + 1500
        while (performance.now() < until) document.title.at(0)
        document.documentElement.dataset['freeAt'] = String(until)
      })
    })
    await Promise.all(
      [enter, letterX, enter].flatMap(({ text, ...key }) => [
        input.send('Input.dispatchKeyEvent', { type: 'keyDown', text, ...key }),
        input.send('Input.dispatchKeyEvent', { type: 'keyUp', ...key }),
      ]),
    )
    const heard = await page.evaluate(() => ({ ...document.documentElement.dataset }))
    assert.strictEqual(heard['heard'], 'Enter x Enter ')
    assert.isBelow(Number(heard['lastPressed']), Number(heard['freeAt']), 'every key was pressed while the page was busy')
  })

/** The same three keys inside one task: nothing at all can draw between them. */
const keysAtOnce = (page: Page) =>
  Effect.promise(() =>
    page.locator('#message-draft').evaluate(field => {
      const press = () => field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      press()
      document.execCommand('insertText', false, 'x')
      press()
    }),
  )

describe('web: the composer follows the timeline once a thread has messages', () => {
  it.layer(session, { excludeTestServices: true, timeout: '90 seconds' })(it => {
    it.effect(
      'first on the new-thread page; after the first send it follows the timeline and keeps the focus; a skip link jumps to it',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* Session
          yield* Effect.flatMap(FileSystem.FileSystem, fs => fs.makeDirectory(`${paths.artifacts}/polish/pp12-order`, { recursive: true }))
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            yield* seeAttached(page, '#message-draft')
            assert.isFalse(yield* composerAfterTimeline(page), 'the new-thread page puts the composer first')
            yield* Effect.promise(() => page.locator('#message-draft').click())
            yield* Effect.promise(() => page.keyboard.type(`Hello (${viewport.name})`))
            const sentFrom = yield* Effect.promise(() => page.locator('#message-draft').elementHandle())
            yield* pressKey(page, 'Enter')
            // Typed on while the first send creates the thread, with the caret left inside the word.
            yield* Effect.promise(() => page.keyboard.type('next'))
            yield* pressKey(page, 'ArrowLeft')
            yield* pressKey(page, 'ArrowLeft')
            yield* seeText(page, '#messages', 'Reply.')
            assert.isTrue(yield* composerAfterTimeline(page), 'a thread with messages puts the composer after the timeline')
            assert.isTrue(yield* focusInDraft(page), 'the first send keeps the focus in the draft')
            assert.isTrue(
              yield* Effect.promise(() => page.evaluate(field => field?.isConnected === true && field.id === 'message-draft', sentFrom)),
              'the first send keeps the field itself',
            )
            yield* Effect.promise(() => page.keyboard.type('X'))
            assert.strictEqual(
              yield* Effect.promise(() => composerValue(page.locator('#message-draft'))),
              'neXxt',
              'the words typed meanwhile and the caret are where the person left them',
            )
            yield* pressKey(page, 'ControlOrMeta+z')
            yield* pressKey(page, 'ControlOrMeta+z')
            assert.strictEqual(
              yield* Effect.promise(() => composerValue(page.locator('#message-draft'))),
              '',
              'Undo still takes back what was typed before the thread had an id',
            )

            const skip = page.getByRole('button', { name: 'Jump to composer' })
            yield* Effect.promise(() => skip.focus())
            yield* paths.shoot(page, `polish/pp12-order/skip-link-${viewport.name}.png`)
            yield* pressKey(page, 'Enter')
            // The focus moves with the command the press runs: wait for it rather than read the next frame.
            yield* Effect.promise(() =>
              page.waitForFunction(() => document.activeElement?.closest('[id$="message-draft"]') != null, undefined, { timeout: 5000 }),
            )
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: one scripted turn per viewport.
      90_000,
    )

    it.effect.each([
      { name: 'real keys on a busy page', press: keysWhileBusy },
      { name: 'keys inside one task', press: keysAtOnce },
    ])(
      'a second Enter before the page drew the first sends each message once: $name',
      given =>
        Effect.gen(function* () {
          const { open } = yield* Session
          const page = yield* open({ name: 'desktop', width: 1280, height: 800 })
          yield* seeAttached(page, '#message-draft')
          yield* Effect.promise(() => page.locator('#message-draft').click())
          yield* Effect.promise(() => page.keyboard.type('hello'))
          yield* pressKey(page, 'Enter')
          yield* seeText(page, '#messages', 'Reply.')
          yield* Effect.promise(() => page.keyboard.type('first message'))
          yield* given.press(page)
          yield* seeAllAnswered(page, 3)
          assert.deepStrictEqual(yield* sentTexts(page), ['hello', 'first message', 'x'])
          assert.strictEqual(yield* Effect.promise(() => composerValue(page.locator('#message-draft'))), '')
        }).pipe(Effect.scoped),
      // Justified: up to three scripted turns.
      90_000,
    )
  })
})

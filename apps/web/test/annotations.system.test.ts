import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, FileSystem } from 'effect'
import { fill, openSession, platform, press, seeText, seeVisible, type Viewport, composerValue } from './dev-session.ts'

/**
 * Annotations on the real dev app (the `annotations` plugin, DSH's Annotate): a person selects part of the agent's answer,
 * presses Annotate, writes a comment and saves it; the passage is underlined with a numbered pin in the margin and the
 * composer's attachment row shows "1 annotation". Sending the next message carries it: the sent message draws the quote,
 * and pressing that quote washes the passage in the timeline. On a phone the selection is a touch selection (the button
 * waits for it to settle, 44 px) and the underlined text itself opens the popover. Screenshots under
 * `apps/web/artifacts/annotations/` with `MAOCODE_SCREENSHOTS=1`.
 */

const answer = 'The retry loop runs three times before it gives up, then the job is marked failed.'
const turns = [{ text: [answer] }, { text: ['Noted, I will make it configurable.'] }]
const script = JSON.stringify([...turns, ...turns])

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 860 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const passage = 'runs three times before it gives up'

/** Where `text` sits in the agent's answer: the first and last line boxes of its range. */
const passageBox = (page: Page, text: string) =>
  Effect.promise(() =>
    page.evaluate(needle => {
      const holder = [...document.querySelectorAll('[data-turn="agent"][data-message-id]')].find(each => each.textContent?.includes(needle))
      const walker = holder === undefined ? undefined : document.createTreeWalker(holder, NodeFilter.SHOW_TEXT)
      let node: Node | null | undefined = walker?.nextNode()
      while (node !== null && node !== undefined && node.textContent?.includes(needle) !== true) node = walker?.nextNode()
      if (node === null || node === undefined) return null
      const start = node.textContent?.indexOf(needle) ?? -1
      const range = document.createRange()
      range.setStart(node, start)
      range.setEnd(node, start + needle.length)
      const lines = [...range.getClientRects()]
      const first = lines[0]
      const last = lines.at(-1)
      return first === undefined || last === undefined ? null : { first: first.toJSON(), last: last.toJSON() }
    }, text),
  )

/** A desktop selection is a mouse drag over the passage; a phone's is the touch selection the page settles on. */
const selectPassage = (page: Page, viewport: Viewport) =>
  Effect.gen(function* () {
    const box = yield* passageBox(page, passage)
    assert.isNotNull(box, 'the answer holds the passage')
    if (box === null) return
    if (viewport.touch !== true) {
      yield* Effect.promise(() => page.mouse.move(box.first.left + 1, box.first.top + box.first.height / 2))
      yield* Effect.promise(() => page.mouse.down())
      yield* Effect.promise(() => page.mouse.move(box.last.right - 1, box.last.top + box.last.height / 2, { steps: 8 }))
      yield* Effect.promise(() => page.mouse.up())
      return
    }
    // A long-press is the platform's own gesture: Playwright has none, so the finger lands, then the selection appears
    // as the OS draws it, and the page reads it once it stops changing.
    yield* Effect.promise(() => page.touchscreen.tap(box.first.left + 2, box.first.top + box.first.height / 2))
    yield* Effect.promise(() =>
      page.evaluate(needle => {
        const holder = [...document.querySelectorAll('[data-turn="agent"][data-message-id]')].find(each => each.textContent?.includes(needle))
        const walker = holder === undefined ? undefined : document.createTreeWalker(holder, NodeFilter.SHOW_TEXT)
        let node: Node | null | undefined = walker?.nextNode()
        while (node !== null && node !== undefined && node.textContent?.includes(needle) !== true) node = walker?.nextNode()
        if (node === null || node === undefined) return
        const start = node.textContent?.indexOf(needle) ?? -1
        const range = document.createRange()
        range.setStart(node, start)
        range.setEnd(node, start + needle.length)
        window.getSelection()?.removeAllRanges()
        window.getSelection()?.addRange(range)
      }, passage),
    )
  })

const highlighted = (page: Page, name: string) => Effect.promise(() => page.evaluate(highlight => CSS.highlights.has(highlight), name))

describe('web: annotations', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'select text, Annotate with a comment, the chip counts it, the sent message quotes it and its quote shows the passage',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(script)
          if (globalThis.process?.env.MAOCODE_SCREENSHOTS === '1')
            yield* (yield* FileSystem.FileSystem).makeDirectory(`${paths.artifacts}/annotations`, { recursive: true })
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `annotations/${name}-${viewport.name}.png`)
            yield* fill(page, '#message-draft', `How does the retry work (${viewport.name})?`)
            yield* press(page, '#message-draft', 'Enter')
            // The posted answer, not its streamed preview: a passage is selected in a message the thread keeps.
            yield* seeText(page, '#messages [data-turn="agent"][data-message-id]', 'then the job is marked failed')
            // The turn is over: nothing redraws the answer under the selection.
            yield* Effect.promise(() => page.locator('#thread-working').waitFor({ state: 'detached', timeout: 30_000 }))

            yield* Effect.promise(() => page.locator('[data-annotations="layer"]').waitFor({ state: 'attached', timeout: 30_000 }))
            yield* selectPassage(page, viewport)
            yield* seeVisible(page, '[data-annotations="annotate"]', 30_000)
            if (viewport.touch === true) {
              const size = yield* Effect.promise(() => page.locator('[data-annotations="annotate"]').boundingBox())
              assert.isAtLeast(size?.height ?? 0, 44, 'a finger-sized Annotate')
            }
            yield* shoot('01-annotate')
            yield* Effect.promise(() => page.locator('[data-annotations="annotate"]').click())
            yield* seeVisible(page, '[data-annotations="comment-field"]')
            yield* fill(page, '[data-annotations="comment-field"]', 'Make the count configurable')
            yield* shoot('02-comment')
            yield* press(page, '[data-annotations="comment-field"]', 'Enter')

            yield* seeText(page, '[data-annotations="open"]', '1 annotation')
            yield* Effect.promise(() => page.waitForFunction(() => CSS.highlights.has('mao-quote')))
            if (viewport.touch === true) {
              // No margin on a phone: the underlined passage itself opens its popover.
              const box = yield* passageBox(page, passage)
              yield* Effect.promise(() => page.touchscreen.tap((box?.first.left ?? 0) + 20, (box?.first.top ?? 0) + (box?.first.height ?? 0) / 2))
            } else {
              yield* seeVisible(page, '[data-annotation-pin="1"]')
              yield* Effect.promise(() => page.locator('[data-annotation-pin="1"]').hover())
            }
            yield* seeText(page, '[data-annotations="mark-comment"]', 'Make the count configurable')
            yield* shoot('03-marked')
            yield* Effect.promise(() => page.keyboard.press('Escape'))

            yield* Effect.promise(() => page.locator('[data-annotations="open"]').click())
            yield* seeText(page, '[data-annotations="popover"] [data-annotation-quote="1"]', passage)
            yield* shoot('04-list')
            yield* Effect.promise(() => page.keyboard.press('Escape'))

            yield* fill(page, '#message-draft', 'See my note')
            yield* press(page, '#message-draft', 'Enter')
            yield* seeText(page, '#messages [data-part="message-quote"]', 'Make the count configurable')
            yield* seeText(page, '#messages', 'Noted, I will make it configurable.')
            yield* Effect.promise(() => page.locator('[data-annotations="open"]').waitFor({ state: 'detached' }))
            assert.isFalse(yield* highlighted(page, 'mao-quote'), 'a sent draft is no longer marked')

            yield* Effect.promise(() => page.locator('#messages [data-part="message-quote"]').first().click())
            yield* Effect.promise(() => page.waitForFunction(() => CSS.highlights.has('mao-quote-flash')))
            yield* shoot('05-sent-quote')
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [], 'no page or console error')
        }).pipe(Effect.scoped),
      // Justified: one dev process, two pages, four scripted turns and the plugin's island chunks' first compile.
      240_000,
    )

    it.effect(
      'drafts survive a reload, an empty draft sends them alone with no text bubble, and a reload after shows none left',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(script)
          if (globalThis.process?.env.MAOCODE_SCREENSHOTS === '1')
            yield* (yield* FileSystem.FileSystem).makeDirectory(`${paths.artifacts}/annotations`, { recursive: true })
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `annotations/${name}-${viewport.name}.png`)
            const answered = Effect.gen(function* () {
              yield* seeText(page, '#messages [data-turn="agent"][data-message-id]', 'then the job is marked failed')
              yield* Effect.promise(() => page.locator('[data-annotations="layer"]').waitFor({ state: 'attached', timeout: 30_000 }))
            })
            yield* fill(page, '#message-draft', `How does the retry work (${viewport.name})?`)
            yield* press(page, '#message-draft', 'Enter')
            yield* answered
            yield* Effect.promise(() => page.locator('#thread-working').waitFor({ state: 'detached', timeout: 30_000 }))
            yield* selectPassage(page, viewport)
            yield* seeVisible(page, '[data-annotations="annotate"]', 30_000)
            yield* Effect.promise(() => page.locator('[data-annotations="annotate"]').click())
            yield* fill(page, '[data-annotations="comment-field"]', 'Make the count configurable')
            yield* press(page, '[data-annotations="comment-field"]', 'Enter')
            yield* seeText(page, '[data-annotations="open"]', '1 annotation')

            // The drafts live on the server: a reload draws the chip and the marks again.
            yield* Effect.promise(() => page.reload())
            yield* answered
            yield* seeText(page, '[data-annotations="open"]', '1 annotation')
            yield* Effect.promise(() => page.waitForFunction(() => CSS.highlights.has('mao-quote')))
            if (viewport.touch !== true) yield* seeVisible(page, '[data-annotation-pin="1"]')

            // No words, only the annotation: Send is on, and Enter sends it.
            assert.strictEqual(yield* Effect.promise(() => composerValue(page.locator('#message-draft'))), '')
            yield* Effect.promise(() => page.locator('#send:not([disabled])').waitFor({ state: 'visible', timeout: 10_000 }))
            yield* shoot('06-quote-only-draft')
            yield* press(page, '#message-draft', 'Enter')
            const sent = page.locator('#messages [data-turn="user"]').filter({ has: page.locator('[data-part="message-quote"]') })
            yield* Effect.promise(() => sent.waitFor({ state: 'visible', timeout: 30_000 }))
            yield* seeText(page, '#messages', 'Noted, I will make it configurable.')
            yield* Effect.promise(() => page.locator('[data-annotations="open"]').waitFor({ state: 'detached' }))
            assert.isFalse(yield* highlighted(page, 'mao-quote'), 'a sent draft is no longer marked')
            // Only the quote, its number and comment: no empty text bubble beside it.
            const unnamed = yield* Effect.promise(() => sent.evaluate(turn => turn.querySelectorAll(':scope > :not([data-part])').length))
            assert.strictEqual(unnamed, 0, 'the sent message draws no text bubble')
            assert.isTrue(yield* Effect.promise(() => page.locator('#send').isDisabled()), 'nothing left to send')
            yield* shoot('06-quote-only-sent')

            yield* Effect.promise(() => page.reload())
            yield* answered
            yield* Effect.promise(() => sent.waitFor({ state: 'visible', timeout: 30_000 }))
            assert.strictEqual(yield* Effect.promise(() => page.locator('[data-annotations="open"]').count()), 0, 'no draft left after the send')
            assert.isFalse(yield* highlighted(page, 'mao-quote'))
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [], 'no page or console error')
        }).pipe(Effect.scoped),
      // Justified: one dev process, two pages, two reloads each, four scripted turns and the plugin's chunks' first compile.
      240_000,
    )
  })
})

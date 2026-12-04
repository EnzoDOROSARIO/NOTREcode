import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import type { Page } from '@playwright/test'
import { count, engine, fill, openSession, platform, press, seeText, seeVisible, type Viewport } from './dev-session.ts'

/**
 * AT4 (plans/17): the clipboard tests above paste a synthetic `ClipboardEvent`, so they prove the handler and not the
 * path a person takes. This one writes a PNG to the browser's real clipboard and pastes it with the real key, so the
 * `paste` event, its `clipboardData.files` and the attachment chip are the browser's, not the test's.
 *
 * The clipboard is the engine's, and the three engines disagree about who may touch it (measured on Playwright 1.65.1,
 * macOS 26.5.1):
 *
 * - Chromium asks the page first: `grantPermissions(['clipboard-read', 'clipboard-write'])` is the setup, and the write
 *   and the read-back both work once granted.
 * - Firefox needs no grant — it writes and reads an image without one — but `grantPermissions` itself refuses both
 *   names (`Unknown permission: clipboard-read`), so asking would fail the test on a permission that does not exist.
 * - WebKit refuses the grant the same way, takes the write, and refuses a page's `navigator.clipboard.read()` ("not
 *   allowed by the user agent"): the paste is what proves the write landed there, and it carries the PNG as a File.
 *
 * `MAOCODE_BROWSER=webkit|firefox` runs this file on either engine (`verification/src/checks/browser-engines.ts`);
 * Chromium stays the default.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844 },
]

const script = JSON.stringify([{ text: ['A blue chart titled build times, trending down.'] }, { text: ['A blue chart titled build times, trending down.'] }])

/**
 * The one thing Chromium needs before a page may touch the clipboard. Firefox and WebKit refuse the permission name
 * itself, so nothing is granted there: asking would fail on a permission those engines have never had, and both write
 * the image without one.
 */
const grantClipboard = (page: Page) =>
  engine.name === 'chromium' ? Effect.promise(() => page.context().grantPermissions(['clipboard-read', 'clipboard-write'])) : Effect.void

/**
 * A chart onto the real clipboard, as a screenshot copied from another app would be, and back off it to prove the
 * write landed: `navigator.clipboard.write` is what a page at `localhost` (a secure context) may do. The read-back is
 * the types the engine hands a page back, `undefined` where the engine refuses the read (WebKit): the paste below is
 * then what proves the write.
 */
const copyChart = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(async () => {
      const canvas = document.createElement('canvas')
      canvas.width = 480
      canvas.height = 300
      const context = canvas.getContext('2d')
      if (context === null) throw new Error('no 2d canvas')
      context.fillStyle = '#f4f6fb'
      context.fillRect(0, 0, 480, 300)
      context.fillStyle = '#1f2a44'
      context.font = 'bold 22px sans-serif'
      context.fillText('Build times', 24, 40)
      context.fillStyle = '#3b6fe0'
      for (const [index, height] of [180, 150, 160, 120, 90, 70].entries()) context.fillRect(40 + index * 70, 270 - height, 44, height)
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
      if (blob === null) throw new Error('no png')
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
      const held = await navigator.clipboard.read().then(
        items => items.flatMap(item => item.types),
        () => undefined,
      )
      return held
    }),
  )

/** The paste key of this platform: the engine fires the page's `paste` event with the clipboard's files. */
const pasteKey = globalThis.process?.platform === 'darwin' ? 'Meta+V' : 'Control+V'

const srcOf = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).first().getAttribute('src'))

describe('web: an image pasted from the real clipboard', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'copy an image, press paste in the composer, and see the chip and the artifact the turn sends',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(script)
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `${viewport.name}-clipboard-${name}.png`)

            // The grant is the setup on Chromium, and nothing on the two engines that refuse the permission name: what
            // this test puts on the clipboard is the write below, on every engine.
            yield* grantClipboard(page)
            const held = yield* copyChart(page)
            if (engine.name === 'webkit')
              assert.isUndefined(held, 'WebKit refuses a page its own clipboard read, so the paste below is the proof the write landed')
            else assert.deepStrictEqual(held, ['image/png'], `the real clipboard holds the PNG the test copied on ${engine.name}`)

            yield* press(page, '#message-draft', pasteKey)
            // The handler's own read of the event: a real paste carries the image as a File, so the tray draws a thumb.
            yield* seeVisible(page, '#attachment-tray [data-part="pending-file"] img')
            assert.strictEqual(yield* count(page, '#attachment-tray [data-part="pending-file"]', ''), 1, 'one pasted image')
            const pasted = yield* srcOf(page, '#attachment-tray [data-part="pending-file"] img')
            const name = (yield* Effect.promise(() => page.locator('#attachment-tray [data-part="pending-file"]').getAttribute('data-tip'))) ?? ''
            assert.isTrue((pasted ?? '').startsWith('data:image/png;base64,'), `the chip previews the pasted PNG, not text (${String(pasted?.slice(0, 40))})`)
            assert.match(name, /\.png/u, 'the chip names the pasted file')
            yield* shoot('01-composer')

            yield* fill(page, '#message-draft', 'What does this chart show?')
            yield* press(page, '#message-draft', 'Enter')
            // The turn sends the image as an artifact, and the timeline draws it back out of the store: the thumbnail
            // is the pasted data URL because that is what was stored, not the tray's copy still in memory.
            yield* seeVisible(page, '#messages [data-part="message-files"] [data-part="file-image"]')
            yield* seeText(page, '#messages', 'A blue chart titled build times')
            assert.strictEqual(yield* srcOf(page, '#messages [data-part="file-image"] img'), pasted, 'the artifact the turn sent is the image that was pasted')
            assert.strictEqual(yield* count(page, '#attachment-tray [data-part="pending-file"]', ''), 0, 'the tray empties once sent')
            yield* shoot('02-timeline')
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Boots the dev server (Vite + runtime) and the engine, then two viewports of a real clipboard write and a turn.
      60_000,
    )
  })
})

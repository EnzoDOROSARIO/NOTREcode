import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, type FileSystem, type Path } from 'effect'
import { composerValue, fill, openSession, platform, pressKey, seeAttached, seeGone, seeText, type Viewport } from '@notrecode/web-testing'

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const script = JSON.stringify(viewports.map(viewport => ({ text: [`Answered (${viewport.name}).`] })))

const draft = (page: Page) => Effect.promise(() => composerValue(page.locator('#message-draft')))

/**
 * The composer bar's words a person reads: a key hint inside a screen-reader-only span is a 1 px box, so a hint that
 * sizes the layout means the bar prints a keyboard instruction a touch screen cannot follow.
 */
const printedHints = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(selector => {
      const bar = document.querySelector(selector)
      if (bar === null) return ['no composer bar']
      const printed: Array<string> = []
      for (const node of bar.querySelectorAll('*')) {
        const own = Array.from(node.childNodes)
          .filter(child => child.nodeType === 3)
          .map(child => child.textContent ?? '')
          .join('')
        if (!/(Enter|⌘|Ctrl)/u.test(own)) continue
        const box = node.getBoundingClientRect()
        if (box.height > 4 && box.width > 4) printed.push(own.trim())
      }
      return printed
    }, '[data-part="composer-bar"]'),
  )

/** Whether the draft overflows its field, and whether the caret at the draft's end still shows inside it. */
const caretInView = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(() => {
      const field = document.querySelector('#message-draft')
      if (field === null || !('caretRect' in field) || typeof field.caretRect !== 'function' || !('value' in field) || typeof field.value !== 'string')
        return { scrolls: false, caretShows: false }
      const caret: DOMRect = field.caretRect(field.value.length)
      const box = field.getBoundingClientRect()
      return { scrolls: field.scrollHeight > field.clientHeight, caretShows: caret.top >= box.top - 1 && caret.bottom <= box.bottom + 1 }
    }),
  )

/** Pastes a plain picture of one colour into the composer, as a screenshot pasted from the clipboard would be. */
const pastePicture = (page: Page, picture: { readonly name: string; readonly colour: string }) =>
  Effect.promise(() =>
    page.evaluate(async ({ name, colour }) => {
      const canvas = document.createElement('canvas')
      canvas.width = 120
      canvas.height = 120
      const context = canvas.getContext('2d')
      if (context === null) throw new Error('no 2d canvas')
      context.fillStyle = colour
      context.fillRect(0, 0, 120, 120)
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
      if (blob === null) throw new Error('no png')
      const transfer = new DataTransfer()
      transfer.items.add(new File([blob], name, { type: 'image/png' }))
      document.querySelector<HTMLElement>('#message-draft')?.focus()
      document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true }))
    }, picture),
  )

const removes = (page: Page) =>
  Effect.promise(() =>
    page.locator('#attachment-tray [data-part="tray-remove"]').evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label') ?? '')),
  )

/** Holds every file read the page starts until the returned effect lets them go, as a large picture on a busy page does. */
const holdReads = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(() => {
      const stream = Blob.prototype.stream
      const released = new Promise<void>(resolve => {
        document.addEventListener('release-reads', () => resolve(), { once: true })
      })
      Blob.prototype.stream = function () {
        const { readable, writable } = new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>()
        void released.then(() => stream.call(this).pipeTo(writable))
        return readable
      }
      void released.then(() => {
        Blob.prototype.stream = stream
      })
    }),
  ).pipe(Effect.as(Effect.promise(() => page.evaluate(() => document.dispatchEvent(new Event('release-reads'))))))

/** 2026-12-24: the name of a picture read late went to the end of what was typed meanwhile, and Cmd+Z reached nothing. */
const typeOnAfterPaste = (input: {
  readonly page: Page
  readonly shoot: (name: string) => Effect.Effect<unknown, unknown, FileSystem.FileSystem | Path.Path>
}) =>
  Effect.gen(function* () {
    const { page, shoot } = input
    yield* Effect.promise(() => page.locator('#message-draft').click())
    yield* Effect.promise(() => page.keyboard.type('Compare '))
    const release = yield* holdReads(page)
    yield* pastePicture(page, { name: 'late.png', colour: '#3b6fe0' })
    yield* seeAttached(page, '[data-part="pending-file"]')
    yield* Effect.promise(() => page.keyboard.type('with that'))
    assert.strictEqual(yield* draft(page), 'Compare with that', 'the picture is still being read')
    yield* release
    yield* seeAttached(page, '#message-draft [data-image-reference="@Image1"]')
    assert.strictEqual(yield* draft(page), 'Compare @Image1 with that')
    yield* Effect.promise(() => page.keyboard.type('!'))
    assert.strictEqual(yield* draft(page), 'Compare @Image1 with that!', 'the caret stayed with the words')
    yield* shoot('01-typed-on')
    yield* pressKey(page, 'ControlOrMeta+z')
    assert.strictEqual(yield* draft(page), 'Compare @Image1 with that')
    yield* pressKey(page, 'ControlOrMeta+z')
    yield* seeGone(page, '[aria-label="Remove late.png"]')
    assert.strictEqual(yield* draft(page), 'Compare with that', 'one Undo takes the picture back')
    yield* pressKey(page, 'ControlOrMeta+z')
    assert.strictEqual(yield* draft(page), 'Compare with ', 'the next one takes the words before it')
    yield* fill(page, '#message-draft', '')
  })

/** Owner 2026-12-19: a picture removed by mistake had no way back. */
const undoRemovedImage = (input: {
  readonly page: Page
  readonly phone: boolean
  readonly shoot: (name: string) => Effect.Effect<unknown, unknown, FileSystem.FileSystem | Path.Path>
}) =>
  Effect.gen(function* () {
    const { page, shoot } = input
    // A picture still being read has a tile already, and its name enters the draft where the caret is once it is read.
    const named = (name: string) => seeAttached(page, `#message-draft [data-image-reference="${name}"]`)
    yield* seeAttached(page, '#message-draft')
    yield* Effect.promise(() => page.locator('#message-draft').click())
    yield* Effect.promise(() => page.keyboard.type('Compare '))
    yield* pastePicture(page, { name: 'before.png', colour: '#3b6fe0' })
    yield* named('@Image1')
    yield* Effect.promise(() => page.keyboard.type('with '))
    yield* pastePicture(page, { name: 'after.png', colour: '#d9663f' })
    yield* named('@Image2')
    yield* Effect.promise(() => page.keyboard.type('please'))
    const whole = yield* draft(page)
    assert.strictEqual(whole, 'Compare @Image1 with @Image2 please')

    yield* Effect.promise(() => page.locator('[aria-label="Remove before.png"]').click())
    yield* seeGone(page, '[aria-label="Remove before.png"]')
    assert.strictEqual(yield* draft(page), 'Compare with @Image2 please')
    yield* shoot('01-removed')

    // With a mouse the × gives the focus back. A finger's press leaves the keyboard closed until the field is tapped.
    if (input.phone) yield* Effect.promise(() => page.locator('#message-draft').focus())
    yield* pressKey(page, 'ControlOrMeta+z')
    yield* seeAttached(page, '[aria-label="Remove before.png"]')
    assert.strictEqual(yield* draft(page), whole)
    assert.deepStrictEqual(yield* removes(page), ['Remove before.png', 'Remove after.png'], 'the picture is back at its place')
    yield* named('@Image1')
    yield* shoot('02-undone')

    yield* pressKey(page, 'ControlOrMeta+Shift+z')
    yield* seeGone(page, '[aria-label="Remove before.png"]')
    assert.strictEqual(yield* draft(page), 'Compare with @Image2 please')
    yield* pressKey(page, 'ControlOrMeta+z')
    yield* seeAttached(page, '[aria-label="Remove before.png"]')

    // The words typed before the × are still Undo's own.
    yield* pressKey(page, 'ControlOrMeta+z')
    assert.strictEqual(yield* draft(page), 'Compare @Image1 with @Image2 ')
  })

describe('web: the composer is an Effect UI body the thread view hosts', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'Shift+Enter keeps typing, Enter sends and clears the field, `/` on an empty field opens the commands, Cmd+Z brings back a picture its × removed',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(script)
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `composer-${viewport.name}-${name}.png`)
            yield* seeAttached(page, '#message-draft')
            const send = page.locator('#send')
            assert.isTrue(yield* Effect.promise(() => send.isDisabled()), 'Send waits for text')
            assert.deepStrictEqual(yield* printedHints(page), [], 'the bar prints no hint a touch screen cannot follow')

            yield* Effect.promise(() => page.locator('#message-draft').click())
            yield* Effect.promise(() => page.keyboard.type('First line'))
            yield* pressKey(page, 'Shift+Enter')
            yield* Effect.promise(() => page.keyboard.type(`second (${viewport.name})`))
            assert.strictEqual(yield* draft(page), `First line\nsecond (${viewport.name})`)
            assert.isFalse(yield* Effect.promise(() => send.isDisabled()), 'Send takes the draft')
            yield* shoot('01-draft')

            yield* pressKey(page, 'Enter')
            yield* seeText(page, '#messages', `Answered (${viewport.name}).`)
            assert.strictEqual(yield* draft(page), '', 'a sent draft leaves the field')
            yield* shoot('02-sent')

            if (viewport.name === 'desktop') {
              yield* Effect.promise(() => page.locator('#message-draft').click())
              for (const line of Array.from({ length: 12 }, (_, index) => String(index + 1))) {
                yield* Effect.promise(() => page.keyboard.type(line))
                yield* pressKey(page, 'Shift+Enter')
              }
              // No typing after the last line break: a typed key scrolls the caret into view on its own and would hide the bug.
              assert.deepStrictEqual(yield* caretInView(page), { scrolls: true, caretShows: true }, 'a line break in a long draft keeps the caret in view')
              yield* fill(page, '#message-draft', '')
            }

            yield* Effect.promise(() => page.locator('#message-draft').focus())
            // `/` is typed, and the card's slash menu offers DSH's commands (a fresh home has no skills).
            yield* pressKey(page, '/')
            yield* seeText(page, '[role="listbox"][aria-label="Mentions and commands"]', '/file')
            assert.strictEqual(yield* draft(page), '/', 'the slash is a character the field keeps')
            yield* pressKey(page, 'Escape')
            yield* fill(page, '#message-draft', '')
            yield* typeOnAfterPaste({ page, shoot: name => shoot(`late-picture-${name}`) })
            yield* undoRemovedImage({ page, phone: viewport.name === 'phone', shoot: name => shoot(`undo-image-${name}`) })
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Boots the dev server (Vite + runtime) and Chromium, then one turn per viewport; the boot alone passed 60 s on a fleet host under load.
      120_000,
    )
  })
})

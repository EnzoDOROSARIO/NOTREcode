import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { count, fill, openSession, platform, press, seeAttached, seeText, seeVisible, text, type Viewport } from '@notrecode/web-testing'

/**
 * A picture pasted into the composer while a turn runs, steered with Cmd/Ctrl+Enter (`agent.steer`): the message joins
 * the running turn and `#messages` shows it with its picture, instead of waiting in the queue (`[data-queued]`).
 *
 * `NOTRECODE_SCREENSHOTS=1` writes `artifacts/steer-pictures/{desktop,phone}-0N-*.png`.
 */

type Page = Parameters<typeof seeText>[0]

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }
const phone: Viewport = { name: 'phone', width: 390, height: 844, touch: true }

const script = JSON.stringify([
  { text: ['Let me write the note.'], toolCalls: [{ name: 'demo_write', params: { text: 'note' } }] },
  { text: ['The picture shows build times.'] },
])

/** Draws a small chart on a canvas and pastes it into the composer, as a screenshot pasted from the clipboard would be. */
const pasteChart = (page: Page) =>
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
      const transfer = new DataTransfer()
      transfer.items.add(new File([blob], 'build-times.png', { type: 'image/png' }))
      document.querySelector<HTMLTextAreaElement>('#message-draft')?.focus()
      document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true }))
    }),
  )

describe('web: a picture steered into a running turn', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    for (const viewport of [desktop, phone])
      it.effect(
        `pastes a picture and steers it with Cmd/Ctrl+Enter while the turn waits on approval at ${viewport.width} px`,
        () =>
          Effect.gen(function* () {
            const { open, pageErrors, paths } = yield* openSession(script)
            const fs = yield* FileSystem.FileSystem
            const path = yield* Path.Path
            yield* fs.makeDirectory(path.join(paths.artifacts, 'steer-pictures'), { recursive: true })
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `steer-pictures/${viewport.name}-${name}.png`)
            yield* seeAttached(page, '#message-draft')
            yield* fill(page, '#message-draft', 'Write a note')
            yield* press(page, '#message-draft', 'Enter')
            yield* seeText(page, '#approval', 'Demo write')
            yield* pasteChart(page)
            yield* seeAttached(page, '#attachment-tray [data-part="pending-file"] img')
            yield* fill(page, '#message-draft', 'what is in @Image1')
            yield* Effect.promise(() => page.locator('#message-draft').focus())
            yield* press(page, '#message-draft', 'ControlOrMeta+Enter')
            yield* seeText(page, '#messages', 'what is in')
            yield* seeVisible(page, '#messages [data-part="inline-image"] img', 10_000)
            assert.strictEqual(yield* count(page, '[data-queued]', ''), 0, 'the picture did not wait in the queue')
            const shown = yield* text(page, '#messages')
            assert.notInclude(shown, 'QueueFailure')
            assert.notInclude(shown, 'not into the running one')
            yield* shoot('01-steered')
            assert.deepStrictEqual(pageErrors, [])
          }).pipe(Effect.scoped),
        // Justified: one dev process and Chromium per viewport, a turn held on its approval, a paste and a steer.
        120_000,
      )
  })
})

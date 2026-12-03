import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import type { Page } from '@playwright/test'
import { count, fill, openSession, platform, press, seeAttached, seeText, type Viewport } from './dev-session.ts'

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844 },
]

const script = JSON.stringify([{ text: ['A blue chart titled build times, trending down.'] }, { text: ['A blue chart titled build times, trending down.'] }])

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

describe('web: attachments', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'paste an image and upload a file in the composer, see previews, send, and see the thumbnail and chip in the timeline',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-web-attach-' })
          const notes = path.join(dir, 'notes.md')
          yield* fs.writeFileString(notes, '# Build log\nall green\n')
          const { paths, open, pageErrors } = yield* openSession(script)
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `${viewport.name}-attachments-${name}.png`)

            // The paste goes to the focused field: dispatched before the composer mounts, it reaches no listener.
            yield* seeAttached(page, '#message-draft')
            yield* pasteChart(page)
            yield* seeAttached(page, '#attachment-tray [data-part="pending-file"] img')
            const chooser = page.waitForEvent('filechooser')
            // DSH's `+` opens the composer's commands: File opens the picker.
            yield* Effect.promise(() => page.locator('#attach').click())
            yield* Effect.promise(() => page.locator('[data-mention="command"]', { hasText: '/file' }).click())
            yield* Effect.promise(async () => (await chooser).setFiles(notes))
            yield* seeText(page, '#attachment-tray', 'notes.md')
            yield* fill(page, '#message-draft', 'What does this chart show?')
            yield* shoot('01-composer')

            yield* press(page, '#message-draft', 'Enter')
            yield* seeAttached(page, '#messages [data-part="file-image"]')
            yield* seeText(page, '#messages [data-part="file-chip"]', 'notes.md')
            yield* seeText(page, '#messages', 'A blue chart titled build times')
            assert.strictEqual(yield* count(page, '#attachment-tray [data-part="pending-file"]', ''), 0, 'the tray empties once sent')
            yield* shoot('02-timeline')
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Boots the dev server (Vite + runtime) and Chromium, then two viewports of paste, upload and a turn.
      60_000,
    )
  })
})

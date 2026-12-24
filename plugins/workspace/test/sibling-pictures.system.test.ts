import { assert, describe, it } from '@effect/vitest'
import { jj } from '@notrecode/kernel-test/child'
import { fill, openSession, platform, press, seeAttached, type Viewport } from '@notrecode/web-testing'
import type { Page } from '@playwright/test'
import { Effect, FileSystem, Path, Schema } from 'effect'

/**
 * Owner, 2026-12-24: an answer shows a picture that sits in another thread's workspace of the project, under `.tmp/`. On
 * the real app: two threads with a workspace each in one scratch jj project, the picture in the helper's, and the answer
 * of the other naming it by its whole path. `NOTRECODE_SCREENSHOTS=1` writes
 * `plugins/workspace/artifacts/sibling-pictures/{desktop,phone}.png`, before the checks, so a refusal is a picture too.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const Created = Schema.Struct({ id: Schema.String })

/** A small bar chart, drawn by the page: a picture whose content tells it was really shown. */
const chart = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(() => {
      const canvas = document.createElement('canvas')
      canvas.width = 640
      canvas.height = 360
      const context = canvas.getContext('2d')
      if (context === null) throw new Error('no 2d canvas')
      context.fillStyle = '#f4f6fb'
      context.fillRect(0, 0, 640, 360)
      context.fillStyle = '#1f2937'
      context.font = '24px sans-serif'
      context.fillText('Share links opened per day', 40, 48)
      for (const [index, height] of [90, 140, 120, 190, 230].entries()) {
        context.fillStyle = index === 4 ? '#e0703b' : '#3b6fe0'
        context.fillRect(40 + index * 116, 320 - height, 84, height)
      }
      return canvas.toDataURL('image/png').split(',')[1] ?? ''
    }),
  )

/** The picture's own width once the browser has decoded it. */
const naturalWidth = async (node: Element) => {
  if (!(node instanceof HTMLImageElement)) return 0
  await node.decode()
  return node.naturalWidth
}

describe('web: a picture in another workspace of the project', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'is drawn in the answer that names it, on a desktop and on a phone',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-sibling-pictures-' }))
          const project = path.join(root, 'postplan')
          yield* fs.makeDirectory(project)
          yield* jj({ args: ['git', 'init'], cwd: project })
          yield* fs.writeFileString(path.join(project, 'app.ts'), 'export const app = 1\n')
          yield* jj({ args: ['describe', '-m', 'base'], cwd: project })
          yield* jj({ args: ['bookmark', 'create', 'main', '-r', '@'], cwd: project })
          yield* jj({ args: ['new'], cwd: project })

          const helper = path.join(root, 'helper')
          const shot = path.join(helper, '.tmp', 'shots', 'share-links.png')
          const artifacts = path.resolve(import.meta.dirname, '..', 'artifacts')
          yield* fs.makeDirectory(path.join(artifacts, 'sibling-pictures'), { recursive: true })
          const { open, openAt, paths, pageErrors, invoke } = yield* openSession(
            JSON.stringify([
              { text: [`The helper measured it. Here is its chart:\n\n![Share links opened per day](${shot})\n\nFriday is the best day so far.`] },
            ]),
            // Only the owner sees them: the page is the owner's, as on `notre serve` at this machine.
            { devArgs: ['--project', project], artifacts, env: { NOTRECODE_WEB_OWNER: '1' } },
          )
          // The scratch project sits in a temp folder, which pictures are always copied from; a person's workspaces do not.
          yield* invoke('config.set', { key: 'artifacts.namedMedia', value: { extraRoots: [] } })
          const thread = (title: string) => Effect.map(invoke('threads.create', { title, project }), body => Schema.decodeUnknownSync(Created)(body).id)

          const first = yield* open(viewports[0] ?? { name: 'desktop', width: 1280, height: 800 })
          const helping = yield* thread('Measure share links')
          yield* invoke('workspaces.create', { thread: helping, project, directory: helper })
          yield* fs.makeDirectory(path.dirname(shot), { recursive: true })
          yield* fs.writeFile(
            shot,
            Uint8Array.from(atob(yield* chart(first)), char => char.charCodeAt(0)),
          )
          yield* Effect.promise(() => first.close())

          const asking = yield* thread('Show me the share link numbers')
          yield* invoke('workspaces.create', { thread: asking, project })

          // Every viewport is drawn before anything is checked, so a refusal leaves both pictures.
          const seen: Array<{ readonly viewport: string; readonly refused: ReadonlyArray<string>; readonly width: number }> = []
          for (const viewport of viewports) {
            const page = yield* openAt(viewport, `/?thread=${encodeURIComponent(asking)}`)
            const panel = page.locator(`[data-thread-panel="${asking}"]`)
            if (seen.length === 0) {
              yield* seeAttached(page, `[data-thread-panel="${asking}"] #message-draft`)
              yield* fill(page, '#message-draft', 'How often are share links opened?')
              yield* press(page, '#message-draft', 'Enter')
            }
            const drawn = panel.locator('[data-part="embed-image"] img')
            const refused = panel.locator('[data-part="embed-problem"]')
            yield* Effect.promise(() =>
              drawn
                .or(refused)
                .first()
                .waitFor({ state: 'visible', timeout: 30_000 })
                .catch(async () => {
                  throw new Error(`${viewport.name}: no picture and no refusal, the page says: ${(await page.locator('body').innerText()).slice(0, 1_500)}`)
                }),
            )
            // The page reads a refused path itself: the refusal may give way to the picture.
            yield* Effect.promise(() => drawn.waitFor({ state: 'visible', timeout: 5_000 }).catch(() => undefined))
            const width = (yield* Effect.promise(() => drawn.count())) === 0 ? 0 : yield* Effect.promise(() => drawn.evaluate(naturalWidth))
            yield* paths.shoot(page, `sibling-pictures/${viewport.name}.png`)
            seen.push({ viewport: viewport.name, refused: yield* Effect.promise(() => refused.allInnerTexts()), width })
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(
            seen,
            viewports.map(({ name }) => ({ viewport: name, refused: [], width: 640 })),
          )
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: boots the dev server and Chromium, makes a jj repository with two workspaces and opens the thread twice.
      180_000,
    )
  })
})

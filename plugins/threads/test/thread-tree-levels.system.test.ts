import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, Schema } from 'effect'
import { notreCli, openSession, openThreads, platform, seeVisible, type Viewport } from '@notrecode/web-plugin/testing'

/**
 * Subagents of subagents in the thread list: every level steps in by the same width, and its tree line leaves from the
 * same place under its parent's row and runs without a gap to the level's last line, past the subagents an opened one
 * draws. A second-level row stood 6 px further in than its parent, the third level stood where the second did, their
 * "N finished" line drew its tree line 30 px away from the rows it opens, and a level's line stopped at an opened
 * subagent and started again at the next one.
 *
 * Screenshots under `plugins/threads/artifacts/` with `NOTRECODE_SCREENSHOTS=1`.
 */
const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 1000 },
  { name: 'phone', width: 390, height: 1100, touch: true },
]

const Created = Schema.Struct({ id: Schema.String })

/** Where a line of the list starts its words, where its tree line stands and its top and bottom, in page pixels. */
const placeOf = (page: Page, selector: string, words: string) =>
  Effect.promise(() =>
    page.locator(selector).evaluate((line, words) => {
      // A row draws its elbow on its own block, a line that is only a button on the item.
      const drawn = [line, ...line.children].find(each => !['none', 'normal'].includes(getComputedStyle(each, '::before').content))
      const box = line.getBoundingClientRect()

      return {
        words: line.querySelector(words)?.getBoundingClientRect().left ?? Number.NaN,
        treeLine: drawn === undefined ? Number.NaN : drawn.getBoundingClientRect().left + Number.parseFloat(getComputedStyle(drawn, '::before').left),
        top: box.top,
        middle: (box.top + box.bottom) / 2,
      }
    }, words),
  )

/** The pixels of a 1 px wide column, top to bottom, that are not of its first one's colour: 0 for a line with no gap. */
const gapsIn = (page: Page, column: { readonly x: number; readonly top: number; readonly bottom: number }) =>
  Effect.promise(async () => {
    const png = await page.screenshot({ animations: 'disabled', scale: 'css' })

    return page.evaluate(
      async ({ bytes, x, top, bottom }) => {
        const image = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: 'image/png' }))
        const canvas = new OffscreenCanvas(image.width, image.height).getContext('2d')
        if (canvas === null) throw new Error('no 2d canvas')
        canvas.drawImage(image, 0, 0)
        const colours = (left: number) => {
          const { data } = canvas.getImageData(left, top, 1, bottom - top)

          return Array.from({ length: bottom - top }, (_, y) => data.slice(y * 4, y * 4 + 3).join())
        }
        const line = colours(x)

        // The column beside it says the line is drawn at all.
        return { gaps: line.filter(colour => colour !== line[0]).length, drawn: line[0] !== colours(x - 3)[0] }
      },
      { bytes: [...png], x: Math.round(column.x), top: Math.round(column.top), bottom: Math.round(column.bottom) },
    )
  })

describe('web: nested subagents in the thread list', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'steps every level in by the same width, on a tree line that runs to the last line of its level',
      () =>
        Effect.gen(function* () {
          const { open, paths, pageErrors, home, invoke } = yield* openSession('[]', { artifacts: new URL('../artifacts', import.meta.url).pathname })
          // Two finished subagents a level, so the third is behind Show more.
          yield* invoke('config.set', { key: 'web.subagentsShown', value: 2 })
          const thread = Effect.fn('test thread create')(function* (title: string) {
            const { id: threadId } = yield* Schema.decodeUnknownEffect(Created)(yield* invoke('threads.create', { title }))
            yield* invoke('messages.send', { thread: threadId, parts: [{ _tag: 'Text', text: title }] })

            return threadId
          })
          /** A level under `parent`: one parked on a wake, then the finished ones, the latest (the one to open) first. */
          const levelUnder = Effect.fn('test level create')(function* (name: string, parent: string) {
            const parked = yield* thread(`${name} parked`)
            const held = yield* thread(`${name} held back`)
            const next = yield* thread(`${name} next`)
            const child = yield* thread(`${name} opened`)
            // A page may not link threads, so these go through the CLI.
            yield* Effect.forEach(
              [parked, held, next, child],
              threadId => notreCli(home, ['ops', 'run', 'threads.link', JSON.stringify({ threadId, parentId: parent, kind: 'delegation' })]),
              { concurrency: 4 },
            )
            yield* invoke('wake.me', { threadId: parked, on: 'timer', target: '30m', message: 'Look again.' })

            return { parent, child, next }
          })
          const first = yield* levelUnder('First', yield* thread('Lead'))
          const second = yield* levelUnder('Second', first.child)
          const third = yield* levelUnder('Third', second.child)
          const levels = [first, second, third]

          for (const viewport of viewports) {
            const page = yield* open(viewport)
            yield* openThreads(page, viewport)
            for (const { parent, child, next } of levels) {
              yield* seeVisible(page, `[data-row-children="${parent}"]`, 30_000)
              yield* Effect.promise(() => page.locator(`[data-row-children="${parent}"]`).click())
              yield* seeVisible(page, `[data-row-children-waiting="${parent}"]`)
              // Finished subagents wait behind their "N finished" line, which keeps the keyboard's focus as it opens.
              const finished = page.locator(`[data-row-children-finished="${parent}"]`)
              yield* Effect.promise(() => finished.press('Enter'))
              yield* seeVisible(page, `[data-child-of="${parent}"][data-thread="${child}"]`)
              yield* seeVisible(page, `[data-child-of="${parent}"][data-thread="${next}"]`)
              yield* seeVisible(page, `[data-row-children-more="${parent}"]`)
              assert.isTrue(
                yield* Effect.promise(() => finished.evaluate(line => line === document.activeElement)),
                `the line pressed keeps the focus (${viewport.name})`,
              )
            }
            // Off the list: a pointed row is filled, and its card covers the lines.
            yield* Effect.promise(() => page.mouse.move(viewport.width - 5, 5))
            yield* paths.shoot(page, `thread-tree-levels-${viewport.name}.png`)

            const row = (id: string) => placeOf(page, `#threads [data-thread="${id}"]`, '[data-part="row-title"]')
            const button = (kind: string, parent: string) => placeOf(page, `#threads li:has(> [data-row-children-${kind}="${parent}"])`, 'button')
            const places = yield* Effect.forEach(levels, ({ parent, child, next }) =>
              Effect.gen(function* () {
                const above = yield* row(parent)
                const lines = {
                  waiting: yield* button('waiting', parent),
                  finished: yield* button('finished', parent),
                  opened: yield* row(child),
                  next: yield* row(next),
                  more: yield* button('more', parent),
                }
                const { x, top, bottom } = { x: lines.waiting.treeLine, top: lines.waiting.top, bottom: lines.more.middle - 8 }
                assert.isAbove(lines.next.top - lines.opened.top, 0, 'the next one is under the opened one')

                return {
                  // The last line's elbow turns 6 px above its middle: its rounded corner is not on the column.
                  line: yield* gapsIn(page, { x, top, bottom }),
                  steps: Object.entries(lines).map(([name, line]) => ({
                    name,
                    words: Math.round(line.words - above.words),
                    treeLine: Math.round(line.treeLine - above.words),
                  })),
                }
              }),
            )
            const [firstLevel] = places
            const treeLines = new Set(firstLevel?.steps.map(({ treeLine }) => treeLine))
            assert.strictEqual(treeLines.size, 1, `the lines of a level share one tree line (${viewport.name})`)
            assert.isAbove(firstLevel?.steps.find(({ name }) => name === 'opened')?.words ?? 0, 0, `the first level steps in (${viewport.name})`)
            assert.deepStrictEqual(
              places.map(({ steps }) => steps),
              levels.map(() => firstLevel?.steps),
              `every level is drawn like the first (${viewport.name})`,
            )
            assert.deepStrictEqual(
              places.map(({ line }) => line),
              levels.map(() => ({ gaps: 0, drawn: true })),
              `every level’s tree line runs to its last line (${viewport.name})`,
            )
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      // Justified: one dev process and Chromium, twelve CLI runs, the list opened at 1280 and 390 px.
      180_000,
    )
  })
})

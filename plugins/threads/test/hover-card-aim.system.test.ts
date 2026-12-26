import type { Page } from '@playwright/test'
import { assert, describe, it } from '@effect/vitest'
import { invokeOperation } from '@notrecode/kernel-test/child'
import { desktop, fill, openSession, platform, press, seeText } from '@notrecode/web-plugin/testing'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { Base64 } from 'effect/encoding'

/**
 * The hover cards several links of a message share, under a real mouse (owner, 2026-12-26: "if there are other places
 * where this could be applied go ahead"): the straight way from a link to its card crosses the next link on the line and
 * keeps the card (`SafeTriangle`), while stopping on that link shows its own. It needs a layout and mouse coordinates.
 */

const Created = Schema.fromJsonString(Schema.Struct({ id: Schema.String }))

/** Two different one-pixel pictures: an answer's pictures are kept by content, so equal ones would hide a switch. */
const pictures = {
  'first.png': 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'second.png': 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
}

const boxOf = (page: Page, selector: string, index = 0) =>
  Effect.promise(async () => {
    const box = await page.locator(selector).nth(index).boundingBox()
    if (box === null) throw new Error(`${selector} ${index} is not drawn`)
    return box
  })

const move = (page: Page, to: { readonly x: number; readonly y: number }, steps: number) => Effect.promise(() => page.mouse.move(to.x, to.y, { steps }))

/**
 * Rests the mouse near the end of the first of `links` until its `card` shows, and answers where that is. A message still
 * moves up while its answer ends, so a link that moved away from under the mouse is aimed at again; one that stayed and
 * opened no card fails.
 */
const restOn = Effect.fn('rest on a link')(function* (input: { readonly page: Page; readonly links: string; readonly card: string; readonly shows: string }) {
  const { page, links, card, shows } = input
  const shown = page.locator(card).filter({ hasText: shows })
  for (let tries = 0; tries < 10; tries += 1) {
    const link = yield* boxOf(page, links)
    const from = { x: link.x + link.width - 4, y: link.y + link.height / 2 }
    yield* move(page, from, 4)
    const opened = yield* Effect.promise(() =>
      shown.waitFor({ timeout: 3_000 }).then(
        () => true,
        () => false,
      ),
    )
    const after = yield* boxOf(page, links)
    const still = after.x === link.x && after.y === link.y

    if (opened && still) return { link, from }
    if (still) return assert.fail(`resting on the link of ${shows} opens its card`)
  }

  return assert.fail(`the link of ${shows} never stood still`)
})

/** From the first of `links` straight to the far corner of its `card`, across the second; then a stop on the second. */
const crossTheNext = Effect.fn('diagonal way to a card')(function* (input: {
  readonly page: Page
  readonly links: string
  readonly card: string
  readonly first: string
  readonly second: string
}) {
  const { page, links, card, first, second } = input
  const { link, from } = yield* restOn({ page, links, card, shows: first })
  const next = yield* boxOf(page, links, 1)
  const shown = yield* boxOf(page, card)
  const goal = { x: shown.x + shown.width - 4, y: shown.y > link.y ? shown.y + 8 : shown.y + shown.height - 8 }
  const x = next.x + 4
  const crossing = { x, y: from.y + ((goal.y - from.y) * (x - from.x)) / (goal.x - from.x) }
  assert.isTrue(goal.x > x && crossing.y > next.y && crossing.y < next.y + next.height, `the way crosses ${second}`)

  yield* move(page, crossing, 4)
  yield* move(page, goal, 10)
  assert.include(yield* Effect.promise(() => page.locator(card).innerText()), first, `the way across ${second} keeps the card of ${first}`)

  yield* move(page, from, 6)
  yield* move(page, crossing, 4)
  yield* seeText(page, card, second)

  yield* move(page, { x: 640, y: 5 }, 4)
  yield* Effect.promise(() => page.locator(card).waitFor({ state: 'detached', timeout: 5_000 }))
})

describe('web: the hover cards of a message under a mouse', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'the way to a card crosses another reference, or another image, and keeps it; stopping on that one shows its card',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const project = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-card-aim-' })
          for (const [name, picture] of Object.entries(pictures))
            yield* fs.writeFile(path.join(project, name), yield* Effect.fromResult(Base64.decode(picture)))
          const answer = 'Both are read: [before](first.png) [after](second.png) are the pictures.'
          const { open, pageErrors } = yield* openSession(JSON.stringify([{ text: [answer] }]), { devArgs: ['--project', project] })
          const page = yield* open(desktop)
          const meta = (name: string) => Effect.promise(async () => (await page.locator(`meta[name="${name}"]`).first().getAttribute('content')) ?? '')
          const server = yield* meta('notrecode-server')
          const token = yield* meta('notrecode-token')
          const create = (title: string) =>
            invokeOperation({ server, token, operation: 'threads.create', input: { title } }).pipe(
              Effect.flatMap(Schema.decodeUnknownEffect(Created)),
              Effect.map(made => made.id),
            )
          const alpha = yield* create('Alpha')
          const bravo = yield* create('Bravo')
          yield* fill(page, '#message-draft', `@thread:${alpha} @thread:${bravo} compare them`)
          yield* press(page, '#message-draft', 'Enter')
          yield* seeText(page, '#messages', 'Both are read')
          const references = '#messages [data-mention-chip="thread"]'
          yield* seeText(page, references, 'Alpha')

          yield* crossTheNext({ page, links: references, card: '[data-part="mention-card"]', first: 'Alpha', second: 'Bravo' })
          yield* crossTheNext({ page, links: '#messages [data-image-ref]', card: '[data-image-preview]', first: 'first.png', second: 'second.png' })
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: one dev process and Chromium.
      90_000,
    )
  })
})

import { assert, describe, it } from '@effect/vitest'
import { invokeOperation } from '@notrecode/kernel-test/child'
import { Effect, FileSystem, Path, type Schema } from 'effect'
import { fill, openSession, platform, press, seeGone, seeText, seeVisible, type Viewport } from '@notrecode/web-plugin/testing'

/**
 * The buttons on the composer's top edge (plans/work/web-thread-ux.md RM-6) in a real browser: a reader back in the
 * messages reads how many are new and what needs them, over the message box and never over it or the text, and the way
 * back ends at the newest message.
 *
 * `NOTRECODE_SCREENSHOTS=1` writes `plugins/threads/artifacts/thread-edge/{desktop,phone}-01-new-and-needs.png`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const longAnswer = ['Here is the plan.', ...Array.from({ length: 40 }, (_, line) => `\n\nStep ${line + 1}: read the file, change it, then run its check.`)]

const script = JSON.stringify([{ text: longAnswer }, ...Array.from({ length: 8 }, () => ({ text: ['The check is green.'] }))])

const edge = '[data-part="thread-edge"]'

describe("web: the composer's edge", () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect.each(viewports)(
      '$name: back in the messages, one button counts what is new and one names what needs the person',
      viewport =>
        Effect.gen(function* () {
          const { open, pageErrors, paths } = yield* openSession(script, { artifacts: `${import.meta.dirname}/../artifacts` })
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          yield* fs.makeDirectory(path.join(paths.artifacts, 'thread-edge'), { recursive: true })
          const page = yield* open(viewport)
          yield* fill(page, '#message-draft', 'Plan the change')
          yield* press(page, '#message-draft', 'Enter')
          yield* seeText(page, '#messages', 'Step 40:')

          const attr = (selector: string, name: string) => Effect.promise(() => page.locator(selector).first().getAttribute(name))
          const server = yield* attr('meta[name="notrecode-server"]', 'content')
          const token = yield* attr('meta[name="notrecode-token"]', 'content')
          const thread = yield* attr('[data-thread-panel]', 'data-thread-panel')
          if (server === null || token === null || thread === null) return assert.fail('the page names its server, token and thread')
          const call = (operation: string, input: Schema.Json) => invokeOperation({ server, token, operation, input })

          // One round and no more: the goal stops and waits for the person.
          yield* call('goals.create', { threadId: thread, objective: 'Ship the change', maxRounds: 1 })
          const line = page.locator('[data-part="thread-line"]', { hasText: 'Goal at its round limit' })
          yield* Effect.promise(() => line.waitFor({ timeout: 60_000 }))
          yield* seeGone(page, `${edge} button:visible`)

          const scroller = page.locator('[id^="thread-scroll"]')
          const box = yield* Effect.promise(() => scroller.boundingBox())
          if (box === null) return assert.fail('the messages are drawn')
          yield* Effect.promise(() => page.mouse.move(box.x + box.width / 2, box.y + box.height / 2))
          yield* Effect.promise(() => page.mouse.wheel(0, -900))
          yield* seeVisible(page, `${edge}[data-away]`, 10_000)
          yield* seeText(page, `${edge} [data-band="goals.goal"]`, 'Goal at its round limit')

          yield* call('messages.send', { thread, parts: [{ _tag: 'Text', text: 'Run the check again' }] })
          yield* call('agent.run', { threadId: thread, wait: true })
          const back = page.locator(`${edge} button[aria-label$="back to the newest message"]`)
          yield* Effect.promise(() => back.filter({ hasText: '2 new' }).waitFor({ timeout: 20_000 }))
          const [drawn, card] = yield* Effect.promise(() =>
            Promise.all([page.locator(edge).boundingBox(), page.locator('[data-part="composer-card"]').boundingBox()]),
          )
          assert.isNotNull(drawn, 'the edge is drawn')
          assert.isNotNull(card, 'the message box is drawn')
          assert.isAtMost(drawn.y + drawn.height, card.y + 1, 'the buttons do not cover the message box')
          assert.isAtMost(drawn.x + drawn.width, viewport.width, 'the buttons fit the screen')
          yield* paths.shoot(page, `thread-edge/${viewport.name}-01-new-and-needs.png`)

          yield* Effect.promise(() => back.click())
          // The edge itself: it holds two buttons until it goes, and a step waits on one element.
          yield* seeGone(page, `${edge}[data-away]`)
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: one dev process and Chromium, and three scripted turns.
      120_000,
    )
  })
})

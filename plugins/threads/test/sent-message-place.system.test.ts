import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, FileSystem, Schema } from 'effect'
import { fill, openSession, platform, press, seeGone, seeVisible, type Viewport } from '@notrecode/web-plugin/testing'

/**
 * A sent message keeps its place (owner 2026-12-25: "my message is shown as last message, that is not ok, it was sent
 * earlier than this"). In the real app at 1280 and 390 px: a message, a turn of many steps after it, and a reader who
 * comes back to the end, where the page lets go of the messages far above. The sent one is among them: it is not drawn
 * under the answers, and scrolling up finds it once, before the answer it asked for.
 *
 * `NOTRECODE_SCREENSHOTS=1` writes `plugins/threads/artifacts/sent-message-place/{end,place}-{desktop,phone}.png`.
 */

const artifacts = `${import.meta.dirname}/../artifacts`

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

/** The messages before the sent one, and the steps of the turn it starts: two messages a step, more than the page keeps. */
const before = 100
const steps = 45

const human = { id: 'local', kind: 'human', installation: null } as const
const agent = { id: 'agent', kind: 'agent', installation: null } as const
const start = Date.UTC(2026, 11, 23, 9)

const exported = (viewport: Viewport) => ({
  format: 'notrecode.threads.export',
  version: 1,
  exportedAt: start,
  thread: {
    id: viewport.name,
    title: `A long day on ${viewport.name}`,
    project: null,
    createdBy: human,
    createdAt: start,
    updatedAt: start + before * 60_000,
    archivedAt: null,
    forkedFrom: null,
    importedFrom: null,
  },
  messages: Array.from({ length: before }, (_, index) => ({
    id: `${viewport.name}-${index + 1}`,
    thread: viewport.name,
    seq: index + 1,
    parts: [{ _tag: 'Text', text: `Row ${index + 1}. On ${viewport.name}.` }],
    author: index % 2 === 0 ? human : agent,
    onBehalfOf: null,
    correlationId: `${viewport.name}-${index + 1}`,
    at: start + index * 60_000,
  })),
})

const Imported = Schema.Struct({ id: Schema.String })

const words = 'Read all of it, then tell me'
const sent = `#messages [data-turn="user"]:has-text("${words}")`
const answer = '#messages [data-message-id]:has-text("The end of the answer.")'

/** Moves the reversed scroll box, whose end is 0, and waits for the frames that report it. */
const scrollTo = (page: Page, top: number) =>
  Effect.promise(() =>
    page.evaluate(async to => {
      const box = document.querySelector('[id^="thread-scroll"]')
      if (box !== null) box.scrollTop = to
      for (let index = 0; index < 6; index += 1) await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
    }, top),
  )

describe('web: a sent message with many messages after it', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'is not drawn last again once the page lets go of it, and is found once where it was sent',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const script = viewports.flatMap(({ name }) => {
            const match = `On ${name}`
            return [
              // Each step asks something else: a run stops after six identical calls.
              ...Array.from({ length: steps }, (_, step) => ({
                match,
                toolCalls: [{ id: `${name}-${step}`, name: 'tools_search', params: { query: `read file ${String(step + 1)}` } }],
              })),
              { match, text: [`${Array.from({ length: 90 }, (_, line) => `Line ${line + 1} of the answer.`).join('\n\n')}\n\nThe end of the answer.`] },
            ]
          })
          yield* fs.makeDirectory(`${artifacts}/sent-message-place`, { recursive: true })
          const { openAt, paths, pageErrors, invoke } = yield* openSession(JSON.stringify(script), { artifacts })
          for (const viewport of viewports) {
            const { id } = Schema.decodeUnknownSync(Imported)(yield* invoke('threads.import', { document: exported(viewport), asNew: true }))
            const page = yield* openAt(viewport, `/?panel=p1&view=thread&thread=${encodeURIComponent(id)}`)
            yield* seeVisible(page, `#messages [data-message-id]:has-text("Row ${before}.")`, 20_000)
            yield* fill(page, '#message-draft', words)
            yield* press(page, '#message-draft', 'Enter')
            yield* seeVisible(page, sent, 20_000)
            yield* seeVisible(page, answer, 60_000)

            // The reader looks up and comes back to the end: the page lets go of what is far above it.
            yield* scrollTo(page, -1_500)
            yield* seeVisible(page, '[id^="to-bottom"]')
            yield* Effect.promise(() => page.locator('[id^="to-bottom"]').click())
            yield* seeGone(page, `#messages [data-message-id]:has-text("Row ${before}.")`)
            yield* paths.shoot(page, `sent-message-place/end-${viewport.name}.png`)
            assert.strictEqual(yield* Effect.promise(() => page.locator(sent).count()), 0, `${viewport.name}: the message is not drawn under the answer`)

            // Up again: it is where it was sent, once.
            yield* scrollTo(page, -1_000_000)
            yield* seeVisible(page, sent, 20_000)
            const order = yield* Effect.promise(() =>
              page.evaluate(
                ({ words, before }) => {
                  const text = document.querySelector('#messages')?.textContent ?? ''
                  return {
                    row: text.indexOf(`Row ${before}.`),
                    sent: text.indexOf(words),
                    last: text.lastIndexOf(words),
                    answer: text.indexOf('Line 1 of the answer.'),
                  }
                },
                { words, before },
              ),
            )
            assert.isAtLeast(order.row, 0, `${viewport.name}: the messages before it are read again`)
            assert.isAbove(order.sent, order.row)
            assert.strictEqual(order.last, order.sent, `${viewport.name}: drawn once`)
            assert.isAbove(order.answer, order.sent)
            yield* paths.shoot(page, `sent-message-place/place-${viewport.name}.png`)
          }
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      // Boots the dev server and Chromium once, then runs a turn of 45 steps in two threads.
      180_000,
    )
  })
})

import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, Schema } from 'effect'
import { openSession, platform, pressKey, seeText, seeVisible, type Viewport } from '@notrecode/web-plugin/testing'

/**
 * Find in thread, loaded with the first search: the shortcut opens it with the field focused, the count starts at the
 * newest match, Enter reaches older ones and marks them, and Escape closes it and drops its marks.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844 },
]
/** More than the newest page (80), so the oldest match, row 11, is one the page has not read. */
const messages = 120
/** Rows 11 and 110 to 119. */
const matches = 11

const human = { id: 'local', kind: 'human', installation: null } as const
const now = Date.UTC(2026, 11, 24, 6)
const exported = {
  format: 'notrecode.threads.export',
  version: 1,
  exportedAt: now,
  thread: {
    id: 'finding',
    title: 'A thread to search',
    project: null,
    createdBy: human,
    createdAt: now - messages * 60_000,
    updatedAt: now,
    archivedAt: null,
    forkedFrom: null,
    importedFrom: null,
  },
  messages: Array.from({ length: messages }, (_, index) => ({
    id: `f${index + 1}`,
    thread: 'finding',
    seq: index + 1,
    parts: [{ _tag: 'Text', text: `Row ${index + 1}.\n\nmore` }],
    author: human,
    onBehalfOf: null,
    correlationId: `f${index + 1}`,
    at: now - (messages - index) * 60_000,
  })),
}

const WithId = Schema.Struct({ id: Schema.String })

/** The words the page marks as the current match. */
const marked = (page: Page) =>
  Effect.promise(() => page.evaluate(() => [...(CSS.highlights.get('notre-find-current') ?? [])].map(range => range.toString()).join('|')))

const markShown = (page: Page, row: string) =>
  Effect.promise(() =>
    page.waitForFunction(row => {
      const [range] = CSS.highlights.get('notre-find-current') ?? []
      return range?.startContainer?.parentElement?.closest('[data-message-id]')?.textContent?.includes(row) === true
    }, row),
  )

describe('find in thread', { timeout: 120_000 }, () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'opens with the shortcut, marks a match nobody has scrolled to, and clears its marks when closed',
      () =>
        Effect.gen(function* () {
          const session = yield* openSession('[]', { artifacts: new URL('../artifacts', import.meta.url).pathname })
          const { id } = Schema.decodeUnknownSync(WithId)(yield* session.invoke('threads.import', { document: exported, asNew: true }))
          for (const viewport of viewports) {
            const page = yield* session.openAt(viewport, `/?panel=p1&view=thread&thread=${encodeURIComponent(id)}`)
            yield* seeVisible(page, `#messages [data-message-id]:has-text("Row ${messages}.")`, 60_000)
            const bar = page.locator('[data-part="thread-find"]')
            assert.strictEqual(yield* Effect.promise(() => bar.count()), 0, 'no bar before the first search')
            yield* pressKey(page, 'ControlOrMeta+f')
            yield* Effect.promise(() => page.locator('[data-find-input]:focus').waitFor({ state: 'visible' }))
            yield* Effect.promise(() => page.keyboard.type('Row 11'))
            yield* seeText(page, '[data-find-count]', `1 of ${matches}`)
            yield* markShown(page, 'Row 119.')
            assert.strictEqual(yield* marked(page), 'Row 11')
            yield* session.paths.shoot(page, `find-bar-${viewport.name}.png`)
            yield* pressKey(page, 'Enter')
            yield* seeText(page, '[data-find-count]', `2 of ${matches}`)
            yield* markShown(page, 'Row 118.')
            yield* pressKey(page, 'Shift+Enter')
            yield* seeText(page, '[data-find-count]', `1 of ${matches}`)
            for (let step = 1; step < matches; step += 1) {
              yield* pressKey(page, 'Enter')
              yield* seeText(page, '[data-find-count]', `${step + 1} of ${matches}`)
            }
            yield* markShown(page, 'Row 11.')
            yield* pressKey(page, 'Escape')
            yield* Effect.promise(() => bar.waitFor({ state: 'detached' }))
            yield* Effect.promise(() => page.waitForFunction(() => !CSS.highlights.has('notre-find-current')))
          }
          assert.deepStrictEqual(session.pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      // Boots the dev server and Chromium, and imports the thread.
      120_000,
    )
  })
})

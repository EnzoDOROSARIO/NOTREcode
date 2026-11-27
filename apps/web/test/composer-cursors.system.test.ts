import { assert, describe, it } from '@effect/vitest'
import { pageTools } from '@maocode/webmcp/driver'
import type { Page } from '@playwright/test'
import { Effect, Path, Schema } from 'effect'
import { fill, openSession, platform, press, seeAttached, seeText, webmcpBrowser, type Viewport } from './dev-session.ts'

/**
 * The caret overlay on a real engine (plan invite-collab C7): mounted standalone over a textarea, it draws one labelled
 * caret per session at the field's own geometry, moves it right with the offset, and follows the field's wrapping.
 * happy-dom cannot lay text out, so this is where the mirror measurement is proved.
 */

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }

describe('composer cursors in a real browser', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'the overlay draws named carets at the field’s own geometry',
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path
          // `/@fs/` serves the probe by absolute path from Vite, as the browser-only modules the page cannot import.
          const probe = `/@fs${path.join(import.meta.dirname, 'fixtures', 'composer-cursors-probe.ts')}`
          const { openAt } = yield* openSession('[]')
          const page = yield* openAt(desktop, '/')
          yield* seeAttached(page, 'body')
          // An expression string, not a function: vitest's transform rewrites `import()` in the test's own module.
          const failures = yield* Effect.promise(() => page.evaluate<ReadonlyArray<string>>(`import(${JSON.stringify(probe)}).then((probe) => probe.run())`))
          assert.deepStrictEqual(failures, [])
        }).pipe(Effect.scoped),
      // Justified: Chromium boots and Vite serves the page before the probe runs.
      60_000,
    )
  })
})

/**
 * Two browser sessions, one thread, through the real thread view (plan invite-collab C7/H1): the dev entry mints a second
 * server token for another participant, the second page is served with that token, and both composers bind to the
 * thread's composer draft once presence lists two people. Text converges, each caret is labelled with its person, and
 * Send clears the field for both — the whole path the H1 mount opens, not the overlay alone.
 */
const pairScript = JSON.stringify([{ text: ['Holding the thread.'] }])
const beaViewport: Viewport = { name: 'desktop-bea', width: 1280, height: 800 }

const waitForField = (page: Page) =>
  Effect.promise(() =>
    page.waitForFunction(
      selector => {
        const field = document.querySelector<HTMLTextAreaElement>(selector)
        return field !== null && field.dataset['shared'] === 'on'
      },
      '#message-draft',
      { timeout: 0 },
    ),
  )

const waitForText = (page: Page, predicate: string) => Effect.promise(() => page.waitForFunction(predicate, undefined, { timeout: 30_000 }))

const CreatedThread = Schema.Struct({ id: Schema.String })
const ShownThread = Schema.Struct({ thread: Schema.Struct({ panel: Schema.String }) })

describe('composer sharing through the thread view', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'two browser sessions in one thread share the composer: text converges, carets are labelled, Send clears both',
      () =>
        Effect.gen(function* () {
          const { open, pageErrors } = yield* openSession(pairScript, {
            browserArgs: webmcpBrowser,
            devArgs: ['--token', 'web-test-alpha'],
            env: {
              MAOCODE_WEB_ENABLE: 'drafts',
              MAOCODE_WEB_SECOND_PARTICIPANT: 'bea',
              MAOCODE_WEB_SECOND_TOKEN: 'web-test-bea',
              MAOCODE_WEB_PRESENCE_HEARTBEAT: '1000',
            },
          })
          const threadTools = (page: Page) =>
            Effect.gen(function* () {
              const tools = pageTools(page)
              yield* Effect.promise(() => tools.ready(['threads.create', 'page.thread.open']))
              return tools
            })
          const openThread = (tools: ReturnType<typeof threadTools> extends Effect.Effect<infer A, never, never> ? A : never, threadId: string) =>
            Effect.gen(function* () {
              const shown = Schema.decodeUnknownSync(ShownThread)((yield* Effect.promise(() => tools.call('page.thread.open', { threadId }))).structuredContent)
              yield* Effect.promise(() => tools.call('page.layout.activate', { panel: shown.thread.panel }))
            })
          const alpha = yield* open(desktop)
          const alphaTools = yield* threadTools(alpha)
          const threadId = Schema.decodeUnknownSync(CreatedThread)(
            (yield* Effect.promise(() => alphaTools.call('threads.create', { title: 'Pairing' }))).structuredContent,
          ).id
          yield* openThread(alphaTools, threadId)
          const bea = yield* open(beaViewport, { as: 'bea' })
          yield* openThread(yield* threadTools(bea), threadId)

          // A failure names the page: both browsers are this test's, and a page error is a failure of the sharing itself.
          alpha.on('pageerror', error => console.log(`ALPHA PAGEERROR ${error.message}`))
          bea.on('pageerror', error => console.log(`BEA PAGEERROR ${error.message}`))
          // Presence lists two people; both composers bind to the thread's one composer draft.
          yield* Effect.all([waitForField(alpha), waitForField(bea)], { concurrency: 'unbounded' })

          yield* fill(alpha, '#message-draft', 'hello ')
          yield* waitForText(bea, `document.querySelector('#message-draft').value === 'hello '`)
          yield* press(bea, '#message-draft', 'End')
          yield* Effect.promise(() => bea.keyboard.type('world', { delay: 20 }))
          yield* Effect.all(
            [
              waitForText(alpha, `document.querySelector('#message-draft').value === 'hello world'`),
              waitForText(bea, `document.querySelector('#message-draft').value === 'hello world'`),
            ],
            { concurrency: 'unbounded' },
          )

          // Each caret carries the other person's name.
          yield* Effect.all(
            [
              Effect.promise(() => alpha.locator('[data-cursor-participant="bea"]').waitFor({ state: 'attached', timeout: 0 })),
              Effect.promise(() => bea.locator('[data-cursor-participant="web-dev"]').waitFor({ state: 'attached', timeout: 0 })),
            ],
            { concurrency: 'unbounded' },
          )

          // Whoever presses Send sends as themselves, and the cleared field reaches the other person.
          yield* press(alpha, '#message-draft', 'Enter')
          yield* Effect.all(
            [
              waitForText(alpha, `document.querySelector('#message-draft').value === ''`),
              waitForText(bea, `document.querySelector('#message-draft').value === ''`),
            ],
            { concurrency: 'unbounded' },
          )
          yield* seeText(alpha, '#messages', 'hello world')
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: Chromium boots, the dev server starts and both browsers wait on presence heartbeats and the CRDT.
      180_000,
    )
  })
})

import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { fill, openSession, platform, press, seeText, type Viewport } from './dev-session.ts'

const turns = [
  { text: ['Starting the dev server.'], toolCalls: [{ name: 'demo_notify', params: { title: 'Dev server', body: 'listening on 5173' } }] },
  { text: ['It is up.'] },
]
const script = JSON.stringify([...turns, ...turns])
const viewports: ReadonlyArray<Viewport> = [{ name: 'desktop', width: 1280, height: 800 }]
const dump = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(() => ({
      threads: document.querySelector('#threads')?.innerHTML.slice(0, 2000),
      messages: document.querySelector('#messages')?.innerText.slice(0, 500),
    })),
  )

describe('probe', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'dumps the notifications state',
      () =>
        Effect.gen(function* () {
          const { open } = yield* openSession(script)
          const page = yield* open(viewports[0]!)
          yield* fill(page, '#message-draft', 'Run the dev server desktop')
          yield* press(page, '#message-draft', 'Enter')
          yield* seeText(page, '#messages', 'It is up.')
          yield* Effect.sleep('300 millis')
          const state = yield* dump(page)
          console.log('MESSAGES', JSON.stringify(state.messages))
          console.log('THREADS', JSON.stringify(state.threads))
          assert.ok(true)
        }),
      60_000,
    )
  })
})

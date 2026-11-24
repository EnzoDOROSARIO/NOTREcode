import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { click, count, fill, openSession, platform, press, seeAttached, seeText, text, type Viewport } from './dev-session.ts'

const answer = ['Here is a helper:\n\n', '```ts\nexport const add = (a: number, b: number) => a + b\n```\n\n', 'It adds two numbers.']

/**
 * Three scripted turns per viewport: an answer with a code block, an approval-requiring tool call, then the answer
 * after the approval. The scripted provider is a real provider, so this runs the production model path without a key.
 */
const turns = [{ text: answer }, { text: ['Writing.'], toolCalls: [{ name: 'demo_write', params: { text: 'hello' } }] }, { text: ['Saved.'] }]
const script = JSON.stringify([...turns, ...turns])

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844 },
]

const phone = (viewport: Viewport) => viewport.width < 768

/** On a phone the sidebar is a drawer: open it before reaching for what it holds. */
const openSidebar = (page: Page, viewport: Viewport) => (phone(viewport) ? click(page, 'button', 'Threads') : Effect.void)

describe('maocode web app', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'starts a thread from the composer, streams the answer once, and continues the turn after approving the inline tool call',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(script)

          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `${viewport.name}-${name}.png`)

            // No thread selected: the page is the composer alone.
            yield* seeAttached(page, '#thread-view[data-empty="true"]')
            yield* shoot('01-empty')

            // The first message creates the thread (`threads.create`), then sends and runs it; Enter sends.
            yield* fill(page, '#message-draft', 'Say hi')
            yield* press(page, '#message-draft', 'Enter')
            yield* seeText(page, '#thread-title', 'Say hi')
            yield* seeText(page, '#messages', 'It adds two numbers.')
            yield* seeText(page, '#messages pre', 'export const add')
            // The streamed preview gives way to the posted message: the answer is drawn once, with no internal labels.
            assert.strictEqual(yield* count(page, '#messages .turn-agent', 'It adds two numbers.'), 1)
            const transcript = yield* text(page, '#messages')
            assert.notInclude(transcript, 'agent.step')
            assert.notInclude(transcript, 'web-dev')
            assert.notInclude(transcript, 'agent:default')
            yield* shoot('02-conversation')

            // The second turn calls demo.write; its `ask` guard parks the run and the card sits under the tool row.
            yield* fill(page, '#message-draft', 'Write a note')
            yield* press(page, '#message-draft', 'Enter')
            yield* seeText(page, '#approval', 'Demo write')
            yield* seeText(page, '#approval-args', 'hello')
            yield* seeText(page, '#approval-reason', 'demo.write')
            yield* seeText(page, '#run-state[data-state="waitingApproval"]', 'Needs approval')
            yield* seeText(page, '#interrupt', '')
            yield* shoot('03-approval')

            // Approving resumes the run: the tool result is posted and the model's next answer arrives.
            yield* click(page, 'button', 'Approve')
            yield* seeText(page, '#messages', 'Saved.')
            yield* seeAttached(page, '#run-state[data-state="completed"]')
            yield* seeText(page, '.tool[data-status="done"]', 'Demo write')

            // A tool row opens to its input and result.
            yield* Effect.promise(() => page.locator('.tool-head', { hasText: 'Demo write' }).click())
            yield* seeText(page, '.tool-body', 'written')
            yield* shoot('04-tool-expanded')

            // Plugins and usage live behind Settings; usage names the thread, not its id.
            yield* openSidebar(page, viewport)
            if (phone(viewport)) yield* shoot('05-drawer')
            yield* click(page, 'button', 'Settings')
            yield* seeText(page, '#plugins', 'Generation')
            yield* click(page, 'tab', 'Usage')
            yield* seeText(page, '#usage-by-thread', 'Say hi')
            yield* shoot('06-settings')
            yield* press(page, '#usage', 'Escape')
            yield* Effect.promise(() => page.close())
          }

          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }),
      // One Node dev process (runtime + SQLite + Vite), one Chromium and six scripted turns over two pages. Every wait
      // above is a DOM signal, so this deadline only bounds a hung run; measured ~4 s.
      20_000,
    )
  })
})

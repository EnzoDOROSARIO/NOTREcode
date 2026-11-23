import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { click, fill, openSession, platform, seeText, text } from './dev-session.ts'

/**
 * Three scripted turns: a plain answer, an approval-requiring tool call, then the answer after the approval. The
 * scripted provider is a real provider, so this runs the production model path without a key.
 */
const script = JSON.stringify([
  { text: ['Hello from the scripted model.'] },
  { text: ['Writing.'], toolCalls: [{ name: 'demo_write', params: { text: 'hello' } }] },
  { text: ['Saved.'] },
])

describe('maocode web app', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'creates a thread, streams the scripted answer, and continues the turn after approving the tool call',
      () =>
        Effect.gen(function* () {
          const { paths, page, pageErrors } = yield* openSession(script)

          // Thread list: create through the same `threads.create` operation the CLI calls; the list comes from threads.watch.
          yield* fill(page, '#thread-draft', 'Fix login')
          yield* click(page, 'button', 'New thread')
          yield* seeText(page, '#thread-title', 'Fix login')
          yield* paths.shoot(page, '01-thread-created.png')

          // The first turn: text deltas from `agent.events`, then the durable assistant message from `messages.watch`.
          yield* fill(page, '#message-draft', 'Say hi')
          yield* click(page, 'button', 'Send')
          yield* seeText(page, '#thread-streaming', 'Hello from the scripted model.')
          yield* paths.shoot(page, '02-answer-streamed.png')
          yield* seeText(page, '#messages', 'Hello from the scripted model.')
          assert.include(yield* text(page, '#messages'), 'agent:default')

          // The second turn calls demo.write; its `ask` guard parks the run and the approval card shows the reason.
          yield* fill(page, '#message-draft', 'Write a note')
          yield* click(page, 'button', 'Send')
          yield* seeText(page, '#approval-reason', 'demo.write')
          yield* paths.shoot(page, '03-approval-needed.png')

          // Approving resumes the run: the tool result is posted and the model's next answer arrives.
          yield* click(page, 'button', 'Approve')
          yield* seeText(page, '#messages', 'Saved.')
          yield* seeText(page, '#run-state', 'completed')
          yield* paths.shoot(page, '04-turn-continued.png')

          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }),
      // One Node dev process (runtime + SQLite + Vite), one Chromium boot and two scripted turns. Every wait above is a
      // DOM signal, so this deadline only bounds a hung run; measured ~4 s.
      20_000,
    )
  })
})

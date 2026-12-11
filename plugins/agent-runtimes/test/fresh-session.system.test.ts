import { assert, describe } from '@effect/vitest'
import { agentRun } from '@maocode/agent-loop'
import { Kernel } from '@maocode/kernel'
import { messagesSend } from '@maocode/threads/contracts'
import { Effect } from 'effect'
import { live, messagesOf, sessionMarkers, spawns, textOf, threadWith, withSession } from './harness.ts'

/**
 * A CLI whose stored session was deleted or expired (`claude` answers "No conversation found with session ID …") fails the
 * turn. The way out is one flag, not a plugin reload: `agent.run { freshSession: true }` starts a new CLI session for that
 * turn, and the next turn resumes the session it created.
 *
 * The fake CLI names the session it started `sess-1` whether it resumed one or not, so the argv it echoes
 * (`resume:` in its text) is what proves the turn did not pass `--resume`; the markers prove the thread keeps exactly one
 * session across the fresh turn.
 */
describe.concurrent('a fresh CLI session on demand', () => {
  live(
    'freshSession drops --resume for one turn and the next turn resumes the stored session',
    () =>
      withSession('claude', () =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadWith('first')
          const first = yield* kernel.invoke(agentRun, { threadId, agent: 'claude-code', wait: true })
          assert.strictEqual(first.state, 'completed')
          assert.deepStrictEqual(sessionMarkers(yield* messagesOf(threadId)), ['sess-1'], 'turn 1 creates the CLI session the thread stores')

          // The caller's stored session is gone, so this turn asks for a new one instead of resuming it.
          yield* kernel.invoke(messagesSend, { thread: threadId, parts: [{ _tag: 'Text', text: 'second' }] })
          const fresh = yield* kernel.invoke(agentRun, { threadId, agent: 'claude-code', freshSession: true, wait: true })
          assert.strictEqual(fresh.state, 'completed')
          const afterFresh = yield* messagesOf(threadId)
          assert.include(textOf(afterFresh), 'prompt:second resume:none', 'the fresh turn starts a new CLI session, without --resume')
          const markers = sessionMarkers(afterFresh)
          // The fake CLI names its session `sess-1` either way, so the count is what says the fresh turn wrote a marker of its
          // own: turn 1's session, then the one the fresh turn started.
          assert.deepStrictEqual(markers, ['sess-1', 'sess-1'], 'the fresh turn stores its own session marker')
          const newest = markers[markers.length - 1]
          assert.isDefined(newest)

          // The fresh session is the thread's session now: a plain turn resumes it again.
          yield* kernel.invoke(messagesSend, { thread: threadId, parts: [{ _tag: 'Text', text: 'third' }] })
          yield* kernel.invoke(agentRun, { threadId, agent: 'claude-code', wait: true })
          assert.include(textOf(yield* messagesOf(threadId)), `prompt:third resume:${newest}`, 'the next run resumes the session the fresh turn created')
        }),
      ),
    spawns(3),
  )

  /**
   * qs-2026-12-11 row 3: a turn whose delivery is uncertain already read its message, so the fresh turn its hint names
   * found nothing pending and answered NothingToRun. A fresh session with nothing pending sends the latest input again.
   */
  live(
    'freshSession with nothing pending sends the last message again, and only that one, in a new CLI session',
    () =>
      withSession('claude', () =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadWith('first')
          assert.strictEqual((yield* kernel.invoke(agentRun, { threadId, agent: 'claude-code', wait: true })).state, 'completed')
          yield* kernel.invoke(messagesSend, { thread: threadId, parts: [{ _tag: 'Text', text: 'second' }] })
          assert.strictEqual((yield* kernel.invoke(agentRun, { threadId, agent: 'claude-code', wait: true })).state, 'completed')

          const fresh = yield* kernel.invoke(agentRun, { threadId, agent: 'claude-code', freshSession: true, wait: true })
          assert.strictEqual(fresh.state, 'completed')
          const text = textOf(yield* messagesOf(threadId))
          assert.strictEqual(text.split('prompt:second resume:none').length - 1, 1, 'the fresh turn sent the last message, without --resume')
          assert.strictEqual(text.split('prompt:first').length - 1, 1, 'an input an earlier turn answered is not sent again')
        }),
      ),
    spawns(3),
  )
})

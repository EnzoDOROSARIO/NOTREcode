import { assert, describe } from '@effect/vitest'
import { agentRun } from '@notrecode/agent-loop'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { messagesSend, threadsExport, threadsFork, threadsImport } from '@notrecode/threads/contracts'
import { Effect } from 'effect'
import { live, messagesOf, sessionMarkers, spawns, textOf, threadWith, withSession } from './harness.ts'

/**
 * A copied thread holds its parent's messages, and with them the marker naming the parent's CLI session. A turn that
 * resumed it as is wrote the copy's prompt and answer into the parent's conversation: the parent's next turn read them.
 */
const say = (thread: string, text: string) =>
  Effect.flatMap(Effect.service(Kernel), kernel => kernel.invoke(messagesSend, { thread, parts: [{ _tag: 'Text', text }] }))

const turn = (threadId: string, agent: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    assert.strictEqual((yield* kernel.invoke(agentRun, { threadId, agent, wait: true })).state, 'completed')

    return textOf(yield* messagesOf(threadId))
  })

describe.concurrent('a copied thread and its CLI session', () => {
  live(
    'a Claude fork continues in a session of its own, and the parent keeps its own',
    () =>
      withSession('claude', () =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const parent = yield* threadWith('first')
          yield* turn(parent, 'claude-code')
          const fork = yield* kernel.invoke(threadsFork, { threadId: parent })

          yield* say(fork.id, 'aside')
          assert.include(
            yield* turn(fork.id, 'claude-code'),
            'prompt:aside resume:sess-1 forked at:line-3 cwd:',
            'the first turn of the fork copies the session',
          )
          assert.deepStrictEqual(sessionMarkers(yield* messagesOf(fork.id)), ['sess-1', 'sess-1-fork'])

          yield* say(fork.id, 'more')
          assert.include(yield* turn(fork.id, 'claude-code'), 'prompt:more resume:sess-1-fork cwd:', 'the next one resumes the copy')

          yield* say(parent, 'second')
          assert.include(yield* turn(parent, 'claude-code'), 'prompt:second resume:sess-1 cwd:', 'the parent resumes its own session')
        }),
      ),
    spawns(4),
  )

  live(
    'a Claude fork of an earlier message continues from that message',
    () =>
      withSession('claude', () =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const parent = yield* threadWith('first')
          yield* turn(parent, 'claude-code')
          const cut = (yield* messagesOf(parent)).at(-1)?.seq ?? 0
          yield* say(parent, 'second')
          yield* turn(parent, 'claude-code')
          const fork = yield* kernel.invoke(threadsFork, { threadId: parent, atSeq: cut })
          yield* say(fork.id, 'aside')
          const text = yield* turn(fork.id, 'claude-code')
          assert.include(text, 'prompt:aside resume:sess-1 forked at:line-3 cwd:')
          assert.notInclude(text, 'prompt:second')
        }),
      ),
    spawns(3),
  )

  for (const { agent, fresh } of [
    { agent: 'codex', fresh: 'resume:none' },
    { agent: 'copilot', fresh: 'resume:none' },
    { agent: 'opencode', fresh: 'session:none' },
    { agent: 'pi', fresh: 'session:none' },
    { agent: 'antigravity', fresh: 'resume:none' },
    { agent: 'vibe', fresh: 'resume:none' },
  ] as const)
    live(
      `a fork worked by ${agent} starts from the messages, not in the session of its parent`,
      () =>
        withSession(agent, () =>
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const parent = yield* threadWith('first')
            yield* turn(parent, agent)
            assert.isNotEmpty(sessionMarkers(yield* messagesOf(parent)), 'the parent recorded a session')
            const fork = yield* kernel.invoke(threadsFork, { threadId: parent })
            yield* say(fork.id, 'aside')
            assert.include(yield* turn(fork.id, agent), `</conversation-context>\n\naside ${fresh}`)
          }),
        ),
      spawns(2),
    )

  live(
    'an imported copy starts from the messages, not in the session of its source',
    () =>
      withSession('claude', () =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const source = yield* threadWith('first')
          yield* turn(source, 'claude-code')
          const copy = yield* kernel.invoke(threadsImport, { document: yield* kernel.invoke(threadsExport, { threadId: source }), asNew: true })
          yield* say(copy.id, 'aside')
          assert.include(yield* turn(copy.id, 'claude-code'), '</conversation-context>\n\naside resume:none')
        }),
      ),
    spawns(2),
  )
})

import { assert, describe } from '@effect/vitest'
import type { CompactWindowTrial } from '@notrecode/agent-runtime-contracts/runtime-options'
import { agentRun } from '@notrecode/agent-loop'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { messagesSend } from '@notrecode/threads/contracts'
import { Effect } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { firstBootInSetup, live, messagesOf, partsOf, scratch, session, spawns, threadWith } from './harness.ts'

firstBootInSetup()

/** One boot on `dirs`, with the window of every Claude CLI it launches appended to `windows`. */
const boot = <A>(
  dirs: Effect.Success<typeof scratch>,
  windows: Array<unknown>,
  trial: CompactWindowTrial | undefined,
  use: Effect.Effect<A, unknown, Kernel>,
) =>
  session(
    {
      ...dirs,
      mode: 'claude',
      runtimeOptions: { model: 'claude-opus-5-6', ...(trial === undefined ? {} : { claudeCompactWindowTrial: trial }) },
      spawner: real =>
        ChildProcessSpawner.make(command =>
          Effect.andThen(
            Effect.sync(() => {
              if (ChildProcess.isStandardCommand(command) && command.args.some(arg => String(arg).includes('fake-cli.mjs')))
                windows.push(command.options.env?.['CLAUDE_CODE_AUTO_COMPACT_WINDOW'])
            }),
            real.spawn(command),
          ),
        ),
    },
    use,
  )

const answer = (threadId: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const done = yield* kernel.invoke(agentRun, { threadId, agent: 'claude-code', wait: true })
    assert.strictEqual(done.state, 'completed')
  })

/** The windows the thread's session markers record. */
const recorded = (threadId: string) =>
  Effect.map(messagesOf(threadId), messages =>
    partsOf(messages).flatMap(part =>
      part._tag === 'Extension' && typeof part.data === 'object' && part.data !== null && 'sessionId' in part.data
        ? ['compactWindow' in part.data ? part.data.compactWindow : null]
        : [],
    ),
  )

describe('a trial of compaction windows', () => {
  live(
    'gives a new session its window, records it, and leaves it that window after the trial ends',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const windows: Array<unknown> = []
        const threadId = yield* boot(
          dirs,
          windows,
          { model: 'claude-opus-5-6', windows: [233_000] },
          Effect.gen(function* () {
            const opened = yield* threadWith('first')
            yield* answer(opened)
            assert.deepStrictEqual(yield* recorded(opened), [233_000])

            return opened
          }),
        )
        assert.deepStrictEqual(windows, ['233000'])
        yield* boot(
          dirs,
          windows,
          undefined,
          Effect.gen(function* () {
            const kernel = yield* Kernel
            yield* kernel.invoke(messagesSend, { thread: threadId, parts: [{ _tag: 'Text', text: 'second' }] })
            yield* answer(threadId)
            const later = yield* threadWith('another')
            yield* answer(later)
            assert.deepStrictEqual(yield* recorded(later), [null], 'no trial, nothing recorded')
          }),
        )
        assert.deepStrictEqual(windows, ['233000', '233000', '200000'], 'the running session keeps its window; a new one follows the setting')
      }),
    spawns(3),
  )

  live(
    'never moves a session that was open before the trial',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const windows: Array<unknown> = []
        const threadId = yield* boot(dirs, windows, undefined, Effect.tap(threadWith('first'), answer))
        yield* boot(
          dirs,
          windows,
          { model: 'claude-opus-5-6', windows: [233_000] },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            yield* kernel.invoke(messagesSend, { thread: threadId, parts: [{ _tag: 'Text', text: 'second' }] })
            yield* answer(threadId)
          }),
        )
        assert.deepStrictEqual(windows, ['200000', '200000'])
      }),
    spawns(2),
  )
})

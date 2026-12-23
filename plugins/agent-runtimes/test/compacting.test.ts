import { assert, describe } from '@effect/vitest'
import { claudeCodeProtocolId } from '@notrecode/agent-runtime-contracts/ids'
import { agentRun } from '@notrecode/agent-loop'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { runsWatch } from '@notrecode/runs'
import { Effect, Stream } from 'effect'
import { claudeCodeProtocol } from '../src/index.ts'
import { firstBootInSetup, live, scratch, session, spawns, threadWith } from './harness.ts'

firstBootInSetup()

/**
 * Owner 2026-12-23: minutes in which a turn only shortened its conversation read as a command that hung. The CLI says
 * when that starts and ends; the run's journal keeps both, so the page can name it with its own time.
 */
describe('a CLI that shortens its conversation', () => {
  live(
    'is one start and one end in the run’s journal, however often the CLI repeats the start',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const provider = {
          definition: {
            id: 'claude',
            description: 'The scripted Claude Code.',
            protocol: claudeCodeProtocolId,
            binary: process.execPath,
            args: [dirs.fakeCli],
          },
          protocols: [claudeCodeProtocol],
        }
        const progress = yield* session(
          { ...dirs, mode: 'protocols', providers: [provider] },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const threadId = yield* threadWith('ping COMPACTS')
            const run = yield* kernel.invoke(agentRun, { threadId, agent: 'claude', wait: true })
            assert.strictEqual(run.state, 'completed')
            const events = yield* kernel.stream(runsWatch, { runId: run.runId }).pipe(
              Stream.takeUntil(event => event.event._tag === 'Lifecycle' && event.event.state === 'completed'),
              Stream.runCollect,
            )

            return [...events].flatMap(event => (event.event._tag === 'Progress' && event.event.key.startsWith('context.compact') ? [event.event] : []))
          }),
        )
        assert.deepStrictEqual(
          progress.map(event => [event.key, event.label, event.phase]),
          [
            ['context.compact:1', 'context.compact', 'started'],
            ['context.compact:1', null, 'succeeded'],
          ],
        )
      }),
    spawns(1),
  )
})

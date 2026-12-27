import { assert, describe } from '@effect/vitest'
import { agentRun } from '@notrecode/agent-loop'
import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { runsStart } from '@notrecode/runs'
import { StaleEpoch } from '@notrecode/runs/contracts'
import { Deferred, Effect, Logger } from 'effect'
import { firstBootInSetup, live, spawns, threadWith, withSession } from './harness.ts'

/** The turn's drive ends as it does when another server claims the run: its next write is refused. */
const takenOver = definePlugin({
  id: 'test-taken-over',
  version: '1.0.0',
  setup: Effect.succeed([
    contribute(runsStart).around({
      name: 'taken-over',
      wrap: next => input =>
        input.deferDrive === true || input.runId === undefined || !input.kind.startsWith('agent.external.')
          ? next(input)
          : Effect.fail(new StaleEpoch({ runId: input.runId, epoch: 1, message: 'claimed by a newer driver' })),
    }),
  ]),
})

/** The first line that tells how a turn's drive ended, with its level. */
const endLine = Effect.gen(function* () {
  const line = yield* Deferred.make<string>()
  const logger = Logger.make<unknown, void>(options => {
    const text = [options.message].flat().map(String).join(' ')
    if (text.includes('another process') || text.includes('outside its run')) Deferred.doneUnsafe(line, Effect.succeed(`${options.logLevel}: ${text}`))
  })

  return { line: Deferred.await(line).pipe(Effect.timeout('5 seconds')), layer: Logger.layer([logger], { mergeWithExisting: false }) }
})

firstBootInSetup()

describe('a turn another server took over', () => {
  live(
    'another provider joins the journaled turn on the same thread',
    () =>
      withSession(
        'both',
        () =>
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const threadId = yield* threadWith('first task')
            const first = yield* kernel.invoke(agentRun, { threadId, agent: 'claude-code' })
            const second = yield* kernel.invoke(agentRun, { threadId, agent: 'codex' })
            assert.isTrue(first.started)
            assert.isFalse(second.started)
            assert.strictEqual(second.runId, first.runId)
          }),
        { plugins: [takenOver] },
      ),
    spawns(0),
  )

  live(
    'leaves one plain line that names the run, not a failure',
    () =>
      Effect.gen(function* () {
        const log = yield* endLine
        yield* withSession(
          'claude',
          () =>
            Effect.gen(function* () {
              const kernel = yield* Kernel
              const started = yield* kernel.invoke(agentRun, { threadId: yield* threadWith('first task'), agent: 'claude-code' })
              assert.strictEqual(yield* log.line, `Info: run ${started.runId} moved to another process, which continues it`)
            }),
          { plugins: [takenOver] },
        ).pipe(Effect.provide(log.layer))
      }),
    spawns(0),
  )
})

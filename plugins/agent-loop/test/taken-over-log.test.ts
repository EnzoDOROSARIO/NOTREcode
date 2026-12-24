import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { runsStart } from '@notrecode/runs'
import { StaleEpoch } from '@notrecode/runs/contracts'
import { messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Deferred, Effect, Logger } from 'effect'
import { agentRun, turnRunKind } from '../src/index.ts'
import { scratch, session } from './harness.ts'

/** The turn's drive ends as it does when another server claims the run: its next write is refused. */
const takenOver = definePlugin({
  id: 'test-taken-over',
  version: '1.0.0',
  setup: Effect.succeed([
    contribute(runsStart).around({
      name: 'taken-over',
      wrap: next => input =>
        input.deferDrive === true || input.runId === undefined || input.kind !== turnRunKind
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

describe('a turn another server took over', () => {
  it.live('leaves one plain line that names the run, not a failure', () =>
    Effect.gen(function* () {
      const log = yield* endLine
      const dirs = yield* scratch
      yield* session(
        {
          home: dirs.home,
          workspace: dirs.workspace,
          turns: [{ text: ['never said'] }],
          agentLoop: { defaultModel: 'scripted/default' },
          plugins: [takenOver],
        },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'taken over' })
          yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'hello' }] })
          const started = yield* kernel.invoke(agentRun, { threadId: thread.id })
          assert.strictEqual(yield* log.line, `Info: run ${started.runId} moved to another process, which continues it`)
        }),
      ).pipe(Effect.provide(log.layer))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})

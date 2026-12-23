import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { runsList, runsStart } from '@notrecode/runs'
import { messagesList, messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Deferred, Effect, Schedule } from 'effect'
import { agentRun } from '../src/index.ts'
import { scratch, session } from './harness.ts'

/**
 * `notre serve` and the shared `notre daemon` each run a kernel on one home, and both may start a turn for the same
 * message. What a server claims is its own memory, so only the run journal can say that the thread already has a turn.
 */
describe('one message two servers start a native turn for', () => {
  for (const wait of [true, false]) {
    it.live(
      `one turn runs and answers once (${wait ? 'callers that wait' : 'callers that do not wait'})`,
      () =>
        Effect.gen(function* () {
          const dirs = yield* scratch
          const both = yield* Deferred.make<void>()
          let arrived = 0
          /** Holds each server's first start until the other is about to start one too: neither has written a turn yet. */
          const meeting = (name: string) => {
            let met = false
            return definePlugin({
              id: `test-meets-${name}`,
              version: '1.0.0',
              setup: Effect.succeed([
                contribute(runsStart).around({
                  name: 'meets',
                  wrap: next => input =>
                    Effect.gen(function* () {
                      if (input.kind === 'agent.turn' && !met) {
                        met = true
                        arrived += 1
                        if (arrived === 2) yield* Deferred.succeed(both, undefined)
                        yield* Deferred.await(both)
                      }

                      return yield* next(input)
                    }),
                }),
              ]),
            })
          }
          let calls = 0
          const answer = () => {
            calls += 1
            return { text: ['Hello once.'], usage: { inputTokens: 5, outputTokens: 3 } }
          }
          const options = (name: string) => ({
            home: dirs.home,
            workspace: dirs.workspace,
            agentLoop: { defaultModel: 'scripted/default' },
            turns: [answer, answer],
            plugins: [meeting(name)],
          })
          yield* session(
            options('serve'),
            Effect.gen(function* () {
              const serve = yield* Kernel
              yield* session(
                options('daemon'),
                Effect.gen(function* () {
                  const daemon = yield* Kernel
                  const thread = yield* serve.invoke(threadsCreate, { title: 'two servers' })
                  yield* serve.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'Say hello' }] })
                  const answers = yield* Effect.all(
                    [serve.invoke(agentRun, { threadId: thread.id, wait }), daemon.invoke(agentRun, { threadId: thread.id, wait })],
                    { concurrency: 'unbounded' },
                  )
                  const turns = yield* serve
                    .invoke(runsList, { kind: 'agent.turn', threadId: thread.id, limit: 50 })
                    .pipe(
                      Effect.repeat({ schedule: Schedule.spaced('10 millis'), until: runs => runs.every(run => run.state === 'completed') }),
                      Effect.timeout('5 seconds'),
                    )
                  assert.lengthOf(turns, 1, 'the thread ran one turn')
                  assert.deepStrictEqual(answers.map(run => run.started).sort(), [false, true], 'one server started it, the other joined it')
                  assert.deepStrictEqual([...new Set(answers.map(run => run.runId))], [turns[0]?.runId])
                  const { messages } = yield* serve.invoke(messagesList, { thread: thread.id, limit: 50 })
                  assert.lengthOf(
                    messages.filter(message => message.author.kind === 'agent'),
                    1,
                    'the answer is stored once',
                  )
                  assert.strictEqual(calls, 1, 'the model was called once')
                  // Neither server keeps a claim on the thread: the next message gets a turn of its own.
                  yield* daemon.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'And again' }] })
                  const next = yield* daemon.invoke(agentRun, { threadId: thread.id, wait: true })
                  assert.deepStrictEqual([next.started, next.state], [true, 'completed'])
                }),
              )
            }),
          )
        }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
      // Two boots of the built-in plugins.
      20_000,
    )
  }
})

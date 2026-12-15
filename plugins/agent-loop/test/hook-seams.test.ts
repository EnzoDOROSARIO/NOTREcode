import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import type { ModelRequest } from '@notrecode/models/contracts'
import { runsTimeline } from '@notrecode/runs/contracts'
import { messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { fsRead } from '@notrecode/tools-core/contracts'
import { Effect } from 'effect'
import { agentRun, agentStopCheck, ToolFeedback } from '../src/index.ts'
import { scratch, session } from './harness.ts'

const model = 'scripted/default'

/** A plugin on the seams, as external hooks use them: a note on every read, and a stop check that always asks to continue. */
const seamsPlugin = definePlugin({
  id: 'fixture-seams',
  version: '1.0.0',
  setup: Effect.succeed([
    contribute(fsRead).finalize({
      name: 'stale-read',
      map: output =>
        Effect.gen(function* () {
          const feedback = yield* ToolFeedback
          yield* feedback.add({ source: 'fixture', kind: 'block', text: 'this file is generated; edit the template' })
          yield* feedback.add({ source: 'fixture', kind: 'context', text: 'the template is notes.tpl' })

          return output
        }),
    }),
    contribute(agentStopCheck).finalize({
      name: 'keep-going',
      map: (_, input) => Effect.succeed({ continue: true, reason: `keep going (active: ${input.stopHookActive})` }),
    }),
  ]),
})

const lastMessage = (request: ModelRequest | undefined) => JSON.stringify(request?.messages.at(-1) ?? null)

describe('agent loop seams for hooks', () => {
  it.live(
    'tool feedback reaches the model in the tool result; a stop check keeps the turn going, at most maxStopContinues times',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* dirs.write('notes.txt', 'hello\n')
        const requests: Array<ModelRequest> = []
        const answer = (reply: (request: ModelRequest) => object) => (request: ModelRequest) => {
          requests.push(request)
          return reply(request)
        }
        const run = yield* session(
          {
            home: dirs.home,
            workspace: dirs.workspace,
            agentLoop: { defaultModel: model, maxStopContinues: 2 },
            plugins: [seamsPlugin],
            turns: [
              answer(() => ({ toolCalls: [{ name: 'fs_read', params: { path: 'notes.txt' } }] })),
              answer(() => ({ text: ['Done.'] })),
              answer(() => ({ text: ['Still done.'] })),
              answer(() => ({ text: ['Really done.'] })),
            ],
          },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const thread = yield* kernel.invoke(threadsCreate, { title: 'task' })
            yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'read notes.txt' }] })
            return yield* kernel.invoke(agentRun, { threadId: thread.id, wait: true })
          }),
        )
        assert.deepInclude(run, { started: true, state: 'completed' })
        const toolResult = lastMessage(requests[1])
        assert.include(toolResult, 'hello', 'the tool output is kept')
        assert.include(toolResult, 'Blocked by fixture: this file is generated; edit the template')
        assert.include(toolResult, 'Context from fixture: the template is notes.tpl')
        assert.include(lastMessage(requests[2]), 'A stop hook kept this turn going: keep going (active: false)')
        assert.include(lastMessage(requests[3]), 'keep going (active: true)')
        assert.strictEqual(requests.length, 4, 'the third stop is not checked again: maxStopContinues bounds it')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Boots the local runtime profile (SQLite files, every built-in) and runs four model calls: about 1.5 s on an M-series laptop.
    10_000,
  )

  it.live(
    'journals a stop check only when a plugin contributes to agent.stopCheck',
    () =>
      Effect.gen(function* () {
        const stopChecks = (plugins: ReadonlyArray<typeof seamsPlugin>) =>
          Effect.gen(function* () {
            const dirs = yield* scratch
            return yield* session(
              {
                home: dirs.home,
                workspace: dirs.workspace,
                agentLoop: { defaultModel: model, maxStopContinues: 1 },
                plugins,
                turns: [() => ({ text: ['Done.'] }), () => ({ text: ['Still done.'] })],
              },
              Effect.gen(function* () {
                const kernel = yield* Kernel
                const thread = yield* kernel.invoke(threadsCreate, { title: 'task' })
                yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'hi' }] })
                const run = yield* kernel.invoke(agentRun, { threadId: thread.id, wait: true })
                assert.deepInclude(run, { started: true, state: 'completed' })
                const timeline = yield* kernel.invoke(runsTimeline, { runId: run.runId ?? '' })

                return timeline.entries.filter(entry => entry.kind === 'activity' && entry.name.endsWith(':stop-check')).length
              }),
            )
          })
        assert.strictEqual(yield* stopChecks([]), 0, 'the default impl alone writes no stop-check journal entry')
        assert.strictEqual(yield* stopChecks([seamsPlugin]), 1, 'a contributed stop check is journaled')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Boots the local runtime profile twice (SQLite files, every built-in), one or two model calls each.
    15_000,
  )
})

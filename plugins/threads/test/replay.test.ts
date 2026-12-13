import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { withInvocation } from '@notrecode/kernel/invocation'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect, Schema } from 'effect'
import { messagesSend, modelChangePartKind, threadsReplay } from '../src/contracts.ts'
import { agentRedactionPlugin, threadsPlugin } from '../src/index.ts'
import { agent, alice, createThread, database, send } from './harness.ts'

/** A plugin's own file-writing tool: replay knows it edits a file from its kind and its `path`, never from its name. */
const notesWrite = defineOperation({
  id: 'notes.write',
  kind: 'mutation',
  description: 'Writes a note file. Runs only when the user asked.',
  input: Schema.Struct({ path: Schema.String, text: Schema.String }),
  output: Schema.Struct({ path: Schema.String }),
})
const notesFind = defineOperation({
  id: 'notes.find',
  kind: 'query',
  description: 'Finds notes. Read-only.',
  input: Schema.Struct({ path: Schema.String }),
  output: Schema.Struct({ found: Schema.Number }),
})
const notesPlugin = definePlugin({
  id: 'notes',
  version: '0.0.0',
  operations: [notesWrite, notesFind],
  setup: Effect.succeed([
    contribute(notesWrite).impl({ name: 'test', run: input => Effect.succeed({ path: input.path }) }),
    contribute(notesFind).impl({ name: 'test', run: () => Effect.succeed({ found: 0 }) }),
  ]),
})

const post = (kernel: Effect.Success<ReturnType<typeof makeKernelWithBus>>, thread: string, parts: (typeof messagesSend.input.Type)['parts']) =>
  kernel.invoke(messagesSend, { thread, parts }).pipe(withInvocation(agent))

describe('threads.replay', () => {
  it.live('folds turns, tool spans, edits and model switches from the thread log, frozen at the last seq it read', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin, notesPlugin])
      const thread = yield* createThread(kernel)
      yield* send(kernel, thread.id, 'Rename the login button\nand keep the tests green')
      yield* post(kernel, thread.id, [
        {
          _tag: 'Extension',
          kind: modelChangePartKind,
          data: { from: null, to: { model: 'openai/gpt-x', provider: 'openai', effort: null }, reason: 'initial', by: null, detail: null, runId: null },
        },
        { _tag: 'Text', text: 'On it.' },
        { _tag: 'ToolCall', callId: 'c1', tool: 'notes.write', input: { path: 'src/login.ts', text: 'x' } },
        { _tag: 'ToolCall', callId: 'c2', tool: 'notes.find', input: { path: 'src' } },
      ])
      yield* post(kernel, thread.id, [
        { _tag: 'ToolResult', callId: 'c1', output: { path: 'src/login.ts' }, isError: false },
        { _tag: 'ToolResult', callId: 'c2', output: 'no such folder', isError: true },
      ])
      yield* post(kernel, thread.id, [{ _tag: 'ToolCall', callId: 'c3', tool: 'notes.write', input: { path: 'README.md', text: 'y' } }])

      const replay = yield* kernel.invoke(threadsReplay, { thread: thread.id }).pipe(withInvocation(alice))
      assert.strictEqual(replay.thread, thread.id)
      assert.strictEqual(replay.through, 4)
      assert.strictEqual(replay.truncated, false)
      assert.deepStrictEqual(
        replay.markers.map(marker => [marker.kind, marker.seq, marker.actor, marker.label, marker.files, marker.failed, marker.endAt === null]),
        [
          ['turn', 1, 'alice', 'Rename the login button', [], false, true],
          ['model', 2, 'claude', 'openai/gpt-x', [], false, true],
          ['turn', 2, 'claude', 'On it.', [], false, true],
          ['edit', 2, 'claude', 'notes.write', ['src/login.ts'], false, false],
          ['tool', 2, 'claude', 'notes.find', [], true, false],
          // A call with no result yet is a span still open: replay never shows it finished.
          ['edit', 4, 'claude', 'notes.write', ['README.md'], false, true],
        ],
      )
      const [first, , , edit] = replay.markers
      assert.strictEqual(edit?.callId, 'c1')
      assert.isAtMost(first?.at ?? 0, edit?.at ?? 0)
      assert.strictEqual(new Set(replay.markers.map(marker => marker.id)).size, replay.markers.length)
    }).pipe(Effect.provide(database)),
  )

  it.live('reads the log as the caller, so every redaction on messages.list applies to the markers', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin, agentRedactionPlugin()])
      const thread = yield* createThread(kernel)
      yield* send(kernel, thread.id, 'use sk-live1234567890abcdef please')
      const asHuman = yield* kernel.invoke(threadsReplay, { thread: thread.id }).pipe(withInvocation(alice))
      const asAgent = yield* kernel.invoke(threadsReplay, { thread: thread.id }).pipe(withInvocation(agent))
      assert.include(asHuman.markers[0]?.label ?? '', 'sk-live1234567890abcdef')
      assert.strictEqual(asAgent.markers[0]?.label, 'use [redacted] please')
    }).pipe(Effect.provide(database)),
  )
})

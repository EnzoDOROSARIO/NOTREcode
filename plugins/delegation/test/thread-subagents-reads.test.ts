import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { CurrentInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { human } from '@notrecode/kernel-test/invocation'
import { local } from '@notrecode/runtime'
import { messagesList, messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { ConfigProvider, Effect, FileSystem, Layer, Ref } from 'effect'
import { delegationThreadSubagents } from '../src/contracts.ts'
import { delegationPlugin } from '../src/plugin.ts'

/** Counts the messages every `messages.list` hands out. */
const counting = (read: Ref.Ref<number>) =>
  definePlugin({
    id: 'fixture-message-count',
    version: '1.0.0',
    setup: Effect.succeed([
      contribute(messagesList).around({
        name: 'count-messages',
        wrap: next => input => Effect.tap(next(input), page => Ref.update(read, count => count + page.messages.length)),
      }),
    ]),
  })

describe("a thread's subagent list", () => {
  // 2026-12-24: every change of a thread read its newest 1,000 messages again to learn it had started no CLI subagent.
  it.live(
    'reads no message of a thread that started no CLI subagent',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-subagent-reads-' })
        const read = yield* Ref.make(0)
        const runtime = local({
          project: null,
          pluginLoad: 'off',
          builtins: distribution => distribution.filter(entry => ['threads', 'runs', 'usage', 'catch-up', 'triggers'].includes(entry.id)),
          plugins: [delegationPlugin(), counting(read)],
        })
        const environment = Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: home } })))
        yield* Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'plain' })
          yield* Effect.forEach(
            Array.from({ length: 20 }, (_, index) => `message ${index}`),
            value => kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: value }] }),
            { discard: true },
          )
          yield* Ref.set(read, 0)
          const listed = yield* kernel.invoke(delegationThreadSubagents, { threadId: thread.id })
          assert.strictEqual(listed.count, 0)
          assert.strictEqual(yield* Ref.get(read), 0)
        }).pipe(Effect.provideService(CurrentInvocation, human('alice', { correlationId: 'test' })), Effect.provide(runtime.pipe(Layer.provide(environment))))
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Boots the local runtime.
    15_000,
  )
})

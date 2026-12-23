import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { budgetsPlugin, type BudgetsOptions } from '@notrecode/budgets'
import { human } from '@notrecode/kernel-test/invocation'
import { makeMembersPlugin, membersAdd, orgsCreate } from '@notrecode/members'
import { contribute } from '@notrecode/kernel/contribution'
import { withInvocation } from '@notrecode/kernel/invocation'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { toolsExposed } from '@notrecode/runtime-contracts/exposure'
import { modelsPlugin, type ScriptedTurn, scriptedModels } from '@notrecode/models'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { threadsPlugin } from '@notrecode/threads'
import { messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Effect, FileSystem, Path } from 'effect'
import type { Prompt } from 'effect/ai'
import { SqlClient } from 'effect/sql'
import { advisorAsk } from '../src/contracts.ts'
import { advisorPlugin, type AdvisorOptions } from '../src/plugin.ts'

const alice = human('alice', { correlationId: 'test' })
const bob = human('bob', { correlationId: 'test-bob' })
const carol = human('carol', { correlationId: 'test-carol' })
const root = human('root', { correlationId: 'test-root' })

const fakePrice = { inputPerMillion: 1_000_000, outputPerMillion: 1_000_000 }

/** The tool seam the mcp plugin contributes at runtime: a base `tools.exposed` the exposure finalizer adds to. */
const mcpSeam = definePlugin({
  id: 'advisor-test-mcp',
  version: '1.0.0',
  operations: [toolsExposed],
  setup: Effect.succeed([contribute(toolsExposed).impl({ name: 'base', strength: 'default', run: () => Effect.succeed([]) })]),
})

const databaseFile = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path

  return path.join(yield* fs.makeTempDirectoryScoped(), 'advisor.db')
})

/** Every user text part the provider was handed, joined: what the advisor model reads. */
const promptText = (prompt: Prompt.Prompt) =>
  prompt.content.flatMap(message => (message.role === 'user' ? message.content.flatMap(part => (part.type === 'text' ? [part.text] : [])) : [])).join('\n')

interface SessionOptions {
  readonly turns?: ReadonlyArray<ScriptedTurn>
  readonly advisor?: AdvisorOptions
  readonly budgets?: BudgetsOptions
}

const text = (value: string) => [{ _tag: 'Text' as const, text: value }]

const scenario = (
  title: string,
  options: SessionOptions,
  body: (kernel: KernelShape, prompts: ReadonlyArray<Prompt.Prompt>) => Effect.Effect<void, unknown, SqlClient.SqlClient>,
) =>
  it.effect(title, () =>
    Effect.gen(function* () {
      const filename = yield* databaseFile
      yield* Effect.gen(function* () {
        const prompts: Array<Prompt.Prompt> = []
        const kernel = yield* makeKernelWithBus([
          mcpSeam,
          threadsPlugin,
          modelsPlugin(),
          scriptedModels({
            provider: 'scripted',
            models: ['advisor'],
            price: fakePrice,
            turns: options.turns ?? [{ text: ['looks fine'], usage: { inputTokens: 40, outputTokens: 12 } }],
            onPrompt: prompt => prompts.push(prompt),
          }),
          advisorPlugin(options.advisor ?? { model: 'scripted/advisor' }),
          ...(options.budgets === undefined ? [] : [budgetsPlugin(options.budgets)]),
        ])
        yield* body(kernel, prompts)
      }).pipe(Effect.provide(SqlitePlatform.node({ filename })))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

const provider = (prompts: Array<Prompt.Prompt>, turns?: ReadonlyArray<ScriptedTurn>) =>
  scriptedModels({
    provider: 'scripted',
    models: ['advisor'],
    price: fakePrice,
    turns: turns ?? [{ text: ['looks fine'], usage: { inputTokens: 40, outputTokens: 12 } }],
    onPrompt: prompt => prompts.push(prompt),
  })

describe('advisor', () => {
  scenario('answers from the advisor model over the thread excerpt and names itself with its usage', {}, (kernel, prompts) =>
    Effect.gen(function* () {
      const thread = yield* kernel.invoke(threadsCreate, { title: 'refund flow' }).pipe(withInvocation(alice))
      yield* kernel.invoke(messagesSend, { thread: thread.id, parts: text('review the refund path') }).pipe(withInvocation(alice))
      yield* kernel
        .invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'ToolCall', callId: 'call-1', tool: 'read', input: {} }] })
        .pipe(withInvocation(alice))
      yield* kernel
        .invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'ToolResult', callId: 'call-1', output: 'file body', isError: false }] })
        .pipe(withInvocation(alice))
      yield* kernel.invoke(messagesSend, { thread: thread.id, parts: text('now check the taxes') }).pipe(withInvocation(alice))

      const answer = yield* kernel.invoke(advisorAsk, { threadId: thread.id, question: 'is this safe to ship?' }).pipe(withInvocation(alice))
      assert.deepInclude(answer, {
        advice: 'looks fine',
        model: 'scripted/advisor',
        inputTokens: 40,
        outputTokens: 12,
        costMicros: 52,
        excerptMessages: 3,
      })
      const prompt = promptText(prompts[0]!)
      assert.include(prompt, 'is this safe to ship?')
      assert.include(prompt, 'now check the taxes')
      assert.include(prompt, '[tool read]', 'a tool result is summarized, not replayed')
    }),
  )

  scenario(
    'keeps the newest messages within maxExcerptChars and drops the oldest',
    { advisor: { model: 'scripted/advisor', maxExcerptChars: 5_000 } },
    (kernel, prompts) =>
      Effect.gen(function* () {
        const thread = yield* kernel.invoke(threadsCreate, { title: 'long thread' }).pipe(withInvocation(alice))
        yield* Effect.forEach(
          Array.from({ length: 50 }, (_, index) => index + 1),
          index => kernel.invoke(messagesSend, { thread: thread.id, parts: text(`msg-${index}: ${'x'.repeat(1_000)}`) }).pipe(withInvocation(alice)),
          { discard: true },
        )

        const answer = yield* kernel.invoke(advisorAsk, { threadId: thread.id, question: 'what is left?' }).pipe(withInvocation(alice))
        const prompt = promptText(prompts[0]!)
        assert.isBelow(answer.excerptMessages, 50)
        assert.include(prompt, 'msg-50:')
        assert.notInclude(prompt, 'msg-01:')
        assert.isBelow(prompt.length, 5_000 + 'what is left?'.length + 500)
      }),
  )

  scenario('refuses with AdvisorNotConfigured when no model is set, without calling the provider', { advisor: {} }, (kernel, prompts) =>
    Effect.gen(function* () {
      const thread = yield* kernel.invoke(threadsCreate, { title: 'no model' }).pipe(withInvocation(alice))
      const failure = yield* Effect.flip(kernel.invoke(advisorAsk, { threadId: thread.id, question: 'anyone?' }).pipe(withInvocation(alice)))
      assert.strictEqual(failure._tag, 'AdvisorNotConfigured')
      assert.include(failure.hint, 'plugins.builtin.advisor.config.model')
      assert.lengthOf(prompts, 0)
    }),
  )

  scenario('keeps the threads ReadError tag for a missing thread', {}, kernel =>
    Effect.gen(function* () {
      const failure = yield* Effect.flip(kernel.invoke(advisorAsk, { threadId: 'thread-that-does-not-exist', question: 'hello?' }).pipe(withInvocation(alice)))
      assert.strictEqual(failure._tag, 'ThreadNotFound')
    }),
  )

  scenario(
    'a budget denial fails the ask before the provider is called',
    { budgets: { budgets: [{ id: 'none', scope: 'installation', metric: 'calls', window: 'day', limit: 0 }] } },
    (kernel, prompts) =>
      Effect.gen(function* () {
        const thread = yield* kernel.invoke(threadsCreate, { title: 'over budget' }).pipe(withInvocation(alice))
        const failure = yield* Effect.flip(kernel.invoke(advisorAsk, { threadId: thread.id, question: 'spend?' }).pipe(withInvocation(alice)))
        assert.strictEqual(failure._tag, 'OperationDenied')
        const reason = failure._tag === 'OperationDenied' ? failure.reason : ''
        assert.include(reason, 'budget none')
        assert.lengthOf(prompts, 0)
      }),
  )

  scenario('exposes the ask as one tool with its CLI spelling', {}, kernel =>
    Effect.gen(function* () {
      const exposed = yield* kernel.invoke(toolsExposed, {})
      const [entry] = exposed.flatMap(candidate => (candidate._tag === 'Tool' && candidate.operation === advisorAsk.id ? [candidate] : []))
      assert.deepInclude(entry?.cli, { path: ['advisor', 'ask'] })
      const rendered = JSON.stringify(entry)
      assert.include(rendered, '"field":"threadId"')
      assert.include(rendered, '"field":"question"')
      assert.include(rendered, '{advice|chomp}')
    }),
  )

  it.effect('a viewer is refused: asking an advisor needs steer on the thread, before the provider is called', () =>
    Effect.gen(function* () {
      const filename = yield* databaseFile
      yield* Effect.gen(function* () {
        const prompts: Array<Prompt.Prompt> = []
        const kernel = yield* makeKernelWithBus([
          threadsPlugin,
          makeMembersPlugin({ owners: ['root'] }),
          modelsPlugin(),
          provider(prompts),
          advisorPlugin({ model: 'scripted/advisor' }),
        ])
        yield* kernel.invoke(orgsCreate, { id: 'acme', name: 'Acme' }).pipe(withInvocation(root))
        yield* kernel.invoke(membersAdd, { org: 'acme', participant: 'alice', role: 'member' }).pipe(withInvocation(root))
        yield* kernel.invoke(membersAdd, { org: 'acme', participant: 'bob', role: 'viewer' }).pipe(withInvocation(root))
        const thread = yield* kernel.invoke(threadsCreate, { title: 'shared' }).pipe(withInvocation(alice))
        yield* kernel.invoke(messagesSend, { thread: thread.id, parts: text('ship it?') }).pipe(withInvocation(alice))

        const refused = yield* Effect.flip(kernel.invoke(advisorAsk, { threadId: thread.id, question: 'is this safe?' }).pipe(withInvocation(bob)))
        assert.strictEqual(refused._tag, 'OperationDenied')
        const reason = refused._tag === 'OperationDenied' ? refused.reason : ''
        assert.include(reason, 'role viewer in acme does not allow advisor.ask')
        assert.lengthOf(prompts, 0, 'the refusal happens before any model call')

        const allowed = yield* kernel.invoke(advisorAsk, { threadId: thread.id, question: 'is this safe?' }).pipe(withInvocation(alice))
        assert.strictEqual(allowed.advice, 'looks fine')

        const stranger = yield* Effect.flip(kernel.invoke(advisorAsk, { threadId: thread.id, question: 'is this safe?' }).pipe(withInvocation(carol)))
        assert.strictEqual(stranger._tag, 'OperationDenied', 'a non-member is refused too')
      }).pipe(Effect.provide(SqlitePlatform.node({ filename })))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})

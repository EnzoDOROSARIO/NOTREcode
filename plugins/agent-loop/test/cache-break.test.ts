import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Effect, type Scope } from 'effect'
import { CacheBreak } from '../src/cache-break.ts'
import { agentContext, agentMode, agentRun } from '../src/index.ts'
import { scratch, session } from './harness.ts'

const model = 'scripted/default'

const live = <A, E>(name: string, test: () => Effect.Effect<A, E, NodeServices.NodeServices | Scope.Scope>, timeout?: number) =>
  it.live(name, () => Effect.scoped(Effect.provide(test(), NodeServices.layer)), timeout)

const text = (value: string) => [{ _tag: 'Text' as const, text: value }]

const say = (thread: string, value: string) => Effect.flatMap(Effect.service(Kernel), kernel => kernel.invoke(messagesSend, { thread, parts: text(value) }))

const run = (thread: string) => Effect.flatMap(Effect.service(Kernel), kernel => kernel.invoke(agentRun, { threadId: thread, wait: true }))

/** A model request as the fingerprint reads it: the three sections a provider cache keys on, in its own order. */
const request = (messages: ReadonlyArray<string>, overrides: { readonly system?: string; readonly tools?: ReadonlyArray<unknown> } = {}) => ({
  system: overrides.system ?? 'system prompt',
  tools: overrides.tools ?? [{ name: 'fs_read' }],
  messages: messages.map(content => ({ role: 'user', content })),
})

describe('cache break', () => {
  describe('sectionOf', () => {
    it('names the section that moved first: tools, then system, then the history', () => {
      const previous = CacheBreak.fingerprint(request(['one', 'two']))
      const moved = (overrides: { readonly system?: string; readonly tools?: ReadonlyArray<unknown> }) =>
        CacheBreak.sectionOf({ previous, request: request(['one', 'two'], overrides), compactedSince: false })
      assert.strictEqual(moved({ tools: [{ name: 'fs_write' }] }), 'tools', 'a tool schema below the system prompt breaks first')
      assert.strictEqual(moved({ system: 'other prompt' }), 'system')
      assert.strictEqual(
        CacheBreak.sectionOf({ previous: undefined, request: request(['one']), compactedSince: false }),
        undefined,
        'no earlier step, nothing to break',
      )
    })

    it('tells a compaction from a history that merely grew: a rewritten prefix is compaction, an appended tail is no break', () => {
      const base = request(['one', 'two'])
      const previous = CacheBreak.fingerprint(base)
      const appended = { ...base, messages: [...base.messages, { role: 'user', content: 'three' }] }
      assert.isUndefined(CacheBreak.sectionOf({ previous, request: appended, compactedSince: false }), 'the same bytes plus a tail keep the cache')
      const rewritten = request(['summary of one', 'three'])
      assert.strictEqual(CacheBreak.sectionOf({ previous, request: rewritten, compactedSince: true }), 'compaction')
      assert.strictEqual(CacheBreak.sectionOf({ previous, request: rewritten, compactedSince: false }), 'history')
    })
  })

  live(
    'agent.context reports no cache break while the prefix holds and names the tools a mode switch moved',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session(
          {
            home: dirs.home,
            workspace: dirs.workspace,
            config: true,
            // A mutation in the toolset, so switching to plan mode removes one and the tools hash moves.
            agentLoop: { defaultModel: model, agents: [{ id: 'default', tools: ['fs.read', 'fs.write'] }] },
            turns: [() => ({ text: ['first answer'] }), () => ({ text: ['second answer'] }), () => ({ text: ['the plan'] })],
          },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const thread = yield* kernel.invoke(threadsCreate, { title: 'cache break' })
            yield* say(thread.id, 'first question')
            assert.strictEqual((yield* run(thread.id)).state, 'completed')
            yield* say(thread.id, 'second question')
            assert.strictEqual((yield* run(thread.id)).state, 'completed')
            assert.isNull((yield* kernel.invoke(agentContext, { threadId: thread.id })).cacheBreak, 'two turns on one thread kept the prefix')

            yield* kernel.invoke(agentMode, { threadId: thread.id, mode: 'plan' })
            yield* say(thread.id, 'plan it')
            const third = yield* run(thread.id)
            assert.strictEqual(third.state, 'completed')
            const cacheBreak = (yield* kernel.invoke(agentContext, { threadId: thread.id })).cacheBreak
            assert.isNotNull(cacheBreak, 'plan mode offers other tools, so the prefix moved once')
            assert.strictEqual(cacheBreak?.runId, third.runId, 'the step that missed is the first of the run that switched')
            assert.strictEqual(cacheBreak?.step, 1)
            assert.strictEqual(cacheBreak?.section, 'tools')
          }),
        )
      }),
    // Boots the local runtime profile on a temp home (SQLite, every built-in) and runs three turns.
    20_000,
  )
})

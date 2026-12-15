import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { configSet } from '@notrecode/config/contracts'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { configResolve } from '@notrecode/runtime-contracts/config-resolve'
import { messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Effect, type Scope } from 'effect'
import type { AgentLoopSettings } from '../src/index.ts'
import { agentRun } from '../src/index.ts'
import { scratch, session } from './harness.ts'

const model = 'scripted/default'

/** A plan round, a trigger or a notice: not a person starting the thread. */
const automation: Invocation = { participant: { id: 'trigger:nightly', kind: 'automation' }, scope: {}, correlationId: 'no-default-route' }

/** Every test boots the real local runtime (SQLite, the built-ins, config): over 2 s at load 30. */
const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer)), 20_000)

const boot = (agentLoop: AgentLoopSettings, turns: number) =>
  Effect.map(scratch, dirs => ({
    home: dirs.home,
    workspace: dirs.workspace,
    config: true,
    agentLoop,
    turns: Array.from({ length: turns }, () => ({ text: ['ok'] })),
  }))

/** A thread holding one person's message, ready for a turn. */
const prompted = Effect.gen(function* () {
  const kernel = yield* Kernel
  const thread = yield* kernel.invoke(threadsCreate, { title: 'no default' })
  yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'say ok' }] })

  return thread.id
})

describe('no turn starts on a default', () => {
  live('an automation on a thread nothing picked is refused, even with an installation defaultModel', () =>
    Effect.gen(function* () {
      yield* session(
        yield* boot({ defaultModel: model }, 1),
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* prompted
          const refused = yield* Effect.flip(kernel.invoke(agentRun, { threadId: thread, wait: true }).pipe(withInvocation(automation)))
          assert.strictEqual(refused._tag, 'TurnRouteMissing')
          assert.include(refused._tag === 'TurnRouteMissing' ? refused.hint : '', 'agent.run { model | agent | route }')
          const named = yield* kernel.invoke(agentRun, { threadId: thread, model, wait: true }).pipe(withInvocation(automation))
          assert.deepInclude(named, { started: true, state: 'completed' }, 'a waker that names its model still runs')
        }),
      )
    }),
  )

  live("a person's start runs on the installation's model and the thread keeps it, so a later wake runs on it", () =>
    Effect.gen(function* () {
      yield* session(
        yield* boot({ defaultModel: model }, 2),
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* prompted
          assert.deepInclude(yield* kernel.invoke(agentRun, { threadId: thread, wait: true }), { started: true, state: 'completed' })
          const kept = yield* kernel.invoke(configResolve, { key: 'agent-loop.modelRoute', threadId: thread })
          assert.deepStrictEqual(kept.value, { model, account: null, effort: null })
          assert.strictEqual(kept.source, 'thread')
          yield* kernel.invoke(messagesSend, { thread, parts: [{ _tag: 'Text', text: 'again' }] })
          const woken = yield* kernel.invoke(agentRun, { threadId: thread, wait: true }).pipe(withInvocation(automation))
          assert.deepInclude(woken, { started: true, state: 'completed' })
        }),
      )
    }),
  )

  live("a person's start with nothing to start on is refused with the way to pick one", () =>
    Effect.gen(function* () {
      yield* session(
        yield* boot({}, 0),
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const refused = yield* Effect.flip(kernel.invoke(agentRun, { threadId: yield* prompted, wait: true }))
          assert.strictEqual(refused._tag, 'TurnRouteMissing')
          assert.include(refused._tag === 'TurnRouteMissing' ? refused.hint : '', 'model picker')
        }),
      )
    }),
  )

  live('a saved defaultAgent still loads and is ignored: the turn runs on the native loop', () =>
    Effect.gen(function* () {
      yield* session(
        yield* boot({ defaultModel: model, defaultAgent: 'codex' }, 1),
        Effect.gen(function* () {
          const kernel = yield* Kernel
          assert.deepInclude(yield* kernel.invoke(agentRun, { threadId: yield* prompted, wait: true }), { started: true, state: 'completed' })
        }),
      )
    }),
  )

  live("a thread's agent is the thread's own: the installation cannot set one for every thread", () =>
    Effect.gen(function* () {
      yield* session(
        yield* boot({ defaultModel: model }, 0),
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const refused = yield* Effect.flip(kernel.invoke(configSet, { key: 'agent-loop.agent', value: 'default', scope: 'installation' }))
          assert.strictEqual(refused._tag, 'ConfigScopeRefused')
          const thread = yield* prompted
          yield* kernel.invoke(configSet, { key: 'agent-loop.agent', value: 'default', scope: 'thread', thread })
        }),
      )
    }),
  )
})

import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { configSet } from '@notrecode/config/contracts'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { threadsCreate } from '@notrecode/threads/contracts'
import { Effect } from 'effect'
import { agentsOfThread } from '../src/contracts.ts'
import { scratch, session } from './harness.ts'

describe('agents.ofThread', () => {
  it.live(
    "names the agent a thread's next turn runs, identity only: the default, then the thread's own agent",
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session(
          {
            home: dirs.home,
            workspace: dirs.workspace,
            config: true,
            turns: [],
            agentLoop: {
              defaultModel: 'scripted/default',
              agents: [{ id: 'builder', name: 'Builder', glyph: 'B', tone: 2, systemPrompt: 'a secret brief' }],
            },
          },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const thread = (yield* kernel.invoke(threadsCreate, { title: 'pairing' })).id
            assert.deepStrictEqual(yield* kernel.invoke(agentsOfThread, { thread }), { id: 'default', name: 'NOTREcode', glyph: '', tone: null })
            yield* kernel.invoke(configSet, { key: 'agent-loop.defaultAgent', value: 'builder', scope: 'thread', thread })
            const builder = yield* kernel.invoke(agentsOfThread, { thread })
            assert.deepStrictEqual(builder, { id: 'builder', name: 'Builder', glyph: 'B', tone: 2 }, 'never the prompt, the model or the tools')
            const missing = yield* Effect.flip(kernel.invoke(agentsOfThread, { thread: 'no-such-thread' }))
            assert.strictEqual(missing._tag, 'ThreadNotFound')
          }),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Boots the local runtime profile with the config built-in.
    20_000,
  )
})

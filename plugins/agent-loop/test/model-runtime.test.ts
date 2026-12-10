import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute, definePlugin, Kernel } from '@maocode/kernel'
import { threadsCreate } from '@maocode/threads/contracts'
import { configSet } from '@maocode/config/contracts'
import { Effect, Ref, type Scope } from 'effect'
import { type AgentInfo, agentRun, agentsGet, agentsList } from '../src/index.ts'
import { scratch, session } from './harness.ts'

/**
 * A model id names the runtime that runs it (`claude-code/claude-opus-5-5`): a turn that names such a model and no agent
 * runs on that runtime, whatever the installation's or the thread's default agent is. Seen live: subagents asked for
 * `claude-code/claude-opus-5-5` ran on codex (the default agent) and failed at once with "codex cannot run".
 */

const runtimeInfo = (id: string): AgentInfo => ({
  id,
  description: `A fixture runtime agent served by its own plugin (${id}).`,
  model: null,
  systemPrompt: '',
  tools: [],
  approvalMode: 'inherit',
  maxSteps: 50,
  isDefault: false,
})

/** A runtime agent as a plugin contributes it: its `agents.list` entry and its own `agent.run` impl keyed by id. */
const runtimeAgent = (id: string, calls: Ref.Ref<ReadonlyArray<string>>) =>
  definePlugin({
    id: `fixture-runtime-${id}`,
    version: '1.0.0',
    setup: Effect.succeed([
      contribute(agentsList).finalize({
        name: id,
        map: agents => Effect.succeed(agents.some(agent => agent.id === id) ? agents : [...agents, runtimeInfo(id)]),
      }),
      contribute(agentsGet).around({
        name: id,
        band: 'policy',
        wrap: next => input => (input.id === id ? Effect.succeed(runtimeInfo(id)) : next(input)),
      }),
      contribute(agentRun).impl({
        name: id,
        strength: 'normal',
        match: { keys: [id] },
        run: input =>
          Ref.update(calls, ids => [...ids, `${input.agent ?? 'default'} ${input.model ?? 'none'}`]).pipe(
            Effect.as({ runId: `fixture-${id}-run`, started: true, state: 'queued' as const }),
          ),
      }),
    ]),
  })

/** Every test boots the real local runtime (SQLite, the built-ins): over 2 s at load 30. */
const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer)), 30_000)

const withRuntimes = (use: (calls: Ref.Ref<ReadonlyArray<string>>) => Effect.Effect<void, unknown, Kernel>) =>
  Effect.gen(function* () {
    const dirs = yield* scratch
    const calls = yield* Ref.make<ReadonlyArray<string>>([])
    yield* session(
      {
        home: dirs.home,
        workspace: dirs.workspace,
        config: true,
        turns: [],
        agentLoop: { defaultModel: 'scripted/default', defaultAgent: 'codex' },
        plugins: [runtimeAgent('codex', calls), runtimeAgent('claude-code', calls)],
      },
      use(calls),
    )
  })

describe('a model id picks its runtime', () => {
  live('agent.run with a claude-code model and no agent runs on claude-code, not on the default codex', () =>
    withRuntimes(calls =>
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const started = yield* kernel.invoke(agentRun, { threadId: 'thread-fixture', model: 'claude-code/claude-opus-5-5', wait: false })
        assert.strictEqual(started.runId, 'fixture-claude-code-run')
        assert.deepStrictEqual(yield* Ref.get(calls), ['claude-code claude-code/claude-opus-5-5'])
      }),
    ),
  )

  live("the caller's model outranks the thread's own agent", () =>
    withRuntimes(calls =>
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const thread = yield* kernel.invoke(threadsCreate, { title: 'a codex thread' })
        yield* kernel.invoke(configSet, { key: 'agent-loop.defaultAgent', value: 'codex', scope: 'thread', thread: thread.id })
        yield* kernel.invoke(agentRun, { threadId: thread.id, model: 'claude-code/claude-opus-5-5', wait: false })
        assert.deepStrictEqual(yield* Ref.get(calls), ['claude-code claude-code/claude-opus-5-5'])
      }),
    ),
  )

  live('a model with no runtime namespace stays with the default agent', () =>
    withRuntimes(calls =>
      Effect.gen(function* () {
        const kernel = yield* Kernel
        yield* kernel.invoke(agentRun, { threadId: 'thread-fixture', model: 'gpt-5.5', wait: false })
        assert.deepStrictEqual(yield* Ref.get(calls), ['codex gpt-5.5'])
      }),
    ),
  )
})

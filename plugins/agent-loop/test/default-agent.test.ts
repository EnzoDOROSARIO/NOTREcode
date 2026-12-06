import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute, defineOperation, definePlugin, Kernel } from '@maocode/kernel'
import { Effect, Ref, Schema, type Scope } from 'effect'
import { type AgentInfo, agentRun, agentsGet, agentsList, agentsSetDefault } from '../src/index.ts'
import { scratch, session } from './harness.ts'

const model = 'scripted/default'

const codexAgent: AgentInfo = {
  id: 'codex',
  description: 'A fixture runtime agent another plugin serves.',
  model: null,
  systemPrompt: '',
  tools: [],
  approvalMode: 'inherit',
  maxSteps: 50,
  isDefault: false,
}

/** A runtime agent as a plugin contributes it: its `agents.list` entry and its own `agent.run` impl keyed by id. */
const runtimeAgent = (calls: Ref.Ref<ReadonlyArray<string>>) =>
  definePlugin({
    id: 'fixture-runtime-codex',
    version: '1.0.0',
    setup: Effect.succeed([
      contribute(agentsList).finalize({
        name: 'codex',
        map: agents => Effect.succeed(agents.some(agent => agent.id === 'codex') ? agents : [...agents, codexAgent]),
      }),
      contribute(agentsGet).around({
        name: 'codex',
        band: 'policy',
        wrap: next => input => (input.id === 'codex' ? Effect.succeed(codexAgent) : next(input)),
      }),
      contribute(agentRun).impl({
        name: 'codex',
        strength: 'normal',
        match: { keys: ['codex'] },
        run: input =>
          Ref.update(calls, ids => [...ids, input.agent ?? 'default']).pipe(Effect.as({ runId: 'fixture-codex-run', started: true, state: 'queued' as const })),
      }),
    ]),
  })

/** The settings this file writes, served by this file: the agent-loop harness boots without the config plugin. */
const configSet = defineOperation({
  id: 'config.set',
  kind: 'mutation',
  description: 'One setting (this file’s own implementation of the seam).',
  input: Schema.Struct({ key: Schema.String, value: Schema.Json }),
  output: Schema.Struct({}),
})

const settingsStore = (written: Ref.Ref<Readonly<Record<string, Schema.Json>>>) =>
  definePlugin({
    id: 'fixture-config',
    version: '1.0.0',
    operations: [configSet],
    setup: Effect.succeed([
      contribute(configSet).impl({ name: 'memory', run: input => Ref.update(written, all => ({ ...all, [input.key]: input.value })).pipe(Effect.as({})) }),
    ]),
  })

/** Every test boots the real local runtime (SQLite, the built-ins): over 2 s at load 30. */
const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout?: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer)), timeout)

describe('agent-loop.defaultAgent', () => {
  live(
    'selects an agent by id: the native agent keeps its id, and an unnamed turn runs the agent that id names',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const calls = yield* Ref.make<ReadonlyArray<string>>([])
        yield* session(
          {
            home: dirs.home,
            workspace: dirs.workspace,
            turns: [],
            agentLoop: { defaultModel: model, defaultAgent: 'codex' },
            plugins: [runtimeAgent(calls)],
          },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const listed = yield* kernel.invoke(agentsList, {})
            assert.deepStrictEqual(
              listed.map(agent => agent.id),
              ['default', 'codex'],
              'the native agent keeps `default`; the runtime agent is its own entry',
            )
            assert.isFalse(listed.find(agent => agent.id === 'default')?.isDefault ?? true, 'the native agent is not renamed into the selection')
            // The native agent stays reachable by its own id, the one other operations describe.
            const native = yield* kernel.invoke(agentsGet, { id: 'default' })
            assert.strictEqual(native.id, 'default')
            assert.include(native.systemPrompt, 'artifacts.put')
            assert.include(native.systemPrompt, 'charts')
            const started = yield* kernel.invoke(agentRun, { threadId: 'thread-unused-by-the-fixture', wait: false })
            assert.deepStrictEqual({ runId: started.runId, started: started.started }, { runId: 'fixture-codex-run', started: true })
            assert.deepStrictEqual(yield* Ref.get(calls), ['codex'], 'the turn ran through the impl that serves `codex`')
          }),
        )
      }),
    30_000,
  )

  live(
    'agents.setDefault takes a start from setup: an agent id makes that agent the default, a model id runs the native loop on it (owner round 37)',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const calls = yield* Ref.make<ReadonlyArray<string>>([])
        const written = yield* Ref.make<Readonly<Record<string, Schema.Json>>>({})
        yield* session(
          { home: dirs.home, workspace: dirs.workspace, turns: [], agentLoop: { defaultModel: model }, plugins: [runtimeAgent(calls), settingsStore(written)] },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const setting = (key: string) => Effect.map(Ref.get(written), all => all[key])
            const agent = yield* kernel.invoke(agentsSetDefault, { route: 'codex' })
            assert.deepStrictEqual(agent, { agent: 'codex', model: null })
            assert.strictEqual(yield* setting('agent-loop.defaultAgent'), 'codex')
            const native = yield* kernel.invoke(agentsSetDefault, { route: 'scripted/default' })
            assert.deepStrictEqual(native, { agent: 'default', model: 'scripted/default' })
            assert.strictEqual(yield* setting('agent-loop.defaultAgent'), 'default')
            assert.strictEqual(yield* setting('agent-loop.defaultModel'), 'scripted/default')
          }),
        )
      }),
    30_000,
  )

  live(
    'a native configured agent named as the default stays in the loop and is marked default',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session(
          {
            home: dirs.home,
            workspace: dirs.workspace,
            turns: [],
            agentLoop: { defaultModel: model, defaultAgent: 'reviewer', agents: [{ id: 'reviewer', description: 'Reviews a change.' }] },
          },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const listed = yield* kernel.invoke(agentsList, {})
            assert.deepStrictEqual(
              listed.map(agent => agent.id),
              ['default', 'reviewer'],
            )
            assert.deepStrictEqual(
              listed.filter(agent => agent.isDefault).map(agent => agent.id),
              ['reviewer'],
            )
          }),
        )
      }),
    30_000,
  )
})

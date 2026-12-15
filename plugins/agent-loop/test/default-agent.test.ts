import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { modelsRecommend } from '@notrecode/models/contracts'
import { Effect, Ref, type Scope } from 'effect'
import { type AgentInfo, agentRun, agentsGet, agentsList } from '../src/index.ts'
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

/** A signed-in Codex subscription as `models.recommend` names it once its runtime loads (ai-accounts' finalize). */
const signedInCodex = definePlugin({
  id: 'fixture-subscription',
  version: '1.0.0',
  setup: Effect.succeed([
    contribute(modelsRecommend).finalize({ name: 'subscription', map: recommendation => Effect.succeed({ ...recommendation, agents: ['codex'] }) }),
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

  // Owner round 51: "Why are harnesses showing as Agents?" An agent profile names the harness that runs it; a CLI
  // runtime is a harness, not an agent. A turn of a profile on the codex harness runs through the impl serving codex.
  live(
    'an agent profile runs on the harness it names: the native loop hands the turn to that runtime',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const calls = yield* Ref.make<ReadonlyArray<string>>([])
        yield* session(
          {
            home: dirs.home,
            workspace: dirs.workspace,
            turns: [],
            agentLoop: { defaultModel: model, agents: [{ id: 'reviewer', name: 'Reviewer', harness: 'codex' }] },
            plugins: [runtimeAgent(calls)],
          },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            assert.deepInclude(
              (yield* kernel.invoke(agentsList, {})).find(agent => agent.id === 'reviewer'),
              { harness: 'codex' },
            )
            const started = yield* kernel.invoke(agentRun, { threadId: 'thread-unused-by-the-fixture', agent: 'reviewer', wait: false })
            assert.strictEqual(started.runId, 'fixture-codex-run')
            assert.deepStrictEqual(yield* Ref.get(calls), ['codex'], 'the profile ran on its harness')
          }),
        )
      }),
    30_000,
  )

  live(
    'with nothing chosen, an unnamed turn starts on the first signed-in subscription, on its CLI’s own model (owner round 37)',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const calls = yield* Ref.make<ReadonlyArray<string>>([])
        yield* session(
          { home: dirs.home, workspace: dirs.workspace, turns: [], plugins: [runtimeAgent(calls), signedInCodex] },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const started = yield* kernel.invoke(agentRun, { threadId: 'thread-unused-by-the-fixture', wait: false })
            assert.strictEqual(started.runId, 'fixture-codex-run')
            assert.deepStrictEqual(yield* Ref.get(calls), ['codex'], 'no setup step picked a model: the connected subscription answers')
          }),
        )
      }),
    30_000,
  )

  live(
    'a model the installation chose keeps the native loop, whatever subscription is signed in',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const calls = yield* Ref.make<ReadonlyArray<string>>([])
        yield* session(
          { home: dirs.home, workspace: dirs.workspace, turns: [], agentLoop: { defaultModel: model }, plugins: [runtimeAgent(calls), signedInCodex] },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            yield* Effect.exit(kernel.invoke(agentRun, { threadId: 'thread-unused-by-the-fixture', wait: false }))
            assert.deepStrictEqual(yield* Ref.get(calls), [], 'agent-loop.defaultModel is a choice: the subscription does not take the turn')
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

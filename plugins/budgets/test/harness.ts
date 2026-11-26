import * as NodeServices from '@effect/platform-node/NodeServices'
import { agentLoopPlugin } from '@maocode/agent-loop'
import { delegationPlugin } from '@maocode/delegation'
import type { Invocation, Kernel } from '@maocode/kernel'
import { modelsPlugin, scriptedModels, type ScriptedStep } from '@maocode/models'
import { builtin, builtinPlugins, local } from '@maocode/runtime'
import { triggersPlugin } from '@maocode/triggers'
import { ConfigProvider, Effect, FileSystem, Layer, Schema, type Scope } from 'effect'
import { budgetsPlugin, type BudgetsOptions } from '../src/index.ts'

const NoConfig = Schema.Struct({})

/** One micro-dollar per token in and out, so a spend reads as a token count. */
const fakePrice = { inputPerMillion: 1_000_000, outputPerMillion: 1_000_000 }

export const alice: Invocation = { participant: { id: 'alice', kind: 'human' }, scope: {}, correlationId: 'test' }

export interface SessionOptions {
  readonly turns: ReadonlyArray<ScriptedStep>
  readonly budgets: BudgetsOptions
  readonly agents?: ReadonlyArray<{ readonly id: string; readonly systemPrompt: string; readonly tools: ReadonlyArray<string> }>
}

/** The local runtime (SQLite, threads, runs, inbox, usage) with scripted models at a fake price, the agent loop, triggers, delegation and budgets. */
export const session = <A, E>(options: SessionOptions, use: Effect.Effect<A, E, Kernel | Scope.Scope>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const home = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-budgets-' })
    const extra = [
      builtin({
        id: 'models',
        description: 'Scripted models at a fake price.',
        enabledByDefault: true,
        config: NoConfig,
        plugins: () => [modelsPlugin(), scriptedModels({ price: fakePrice, turns: options.turns })],
      }),
      builtin({
        id: 'agent-loop',
        description: 'Native agent loop.',
        enabledByDefault: true,
        config: NoConfig,
        plugins: () => [agentLoopPlugin({ defaultModel: 'scripted/default', agents: options.agents ?? [{ id: 'worker', systemPrompt: 'WORKER', tools: [] }] })],
      }),
    ]
    const runtime = local({
      project: null,
      pluginLoad: 'off',
      builtins: [...builtinPlugins.filter(entry => entry.id !== 'triggers' && entry.id !== 'delegation'), ...extra],
      plugins: [triggersPlugin({ reconcileInterval: '50 millis', restartDelay: '50 millis' }), delegationPlugin(), budgetsPlugin(options.budgets)],
    })
    const environment = Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env: { MAOCODE_HOME: home } })))
    return yield* use.pipe(Effect.provide(runtime.pipe(Layer.provide(environment))))
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

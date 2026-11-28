import * as NodeServices from '@effect/platform-node/NodeServices'
import { CurrentInvocation, type Invocation, Kernel } from '@maocode/kernel'
import { builtin, builtinPlugins, local } from '@maocode/runtime'
import { ConfigProvider, Effect, Layer, Schema, type Scope } from 'effect'
import { SqlClient } from 'effect/sql'
import { plansPlugin } from '../src/index.ts'

const alice: Invocation = { participant: { id: 'alice', kind: 'human' }, scope: {}, correlationId: 'test' }

export { alice }

/** An agent calling from inside a turn of `thread`, as the agent loop calls its tools. */
export const agentIn = (thread: string): Invocation => ({
  participant: { id: 'agent:default', kind: 'agent', onBehalfOf: alice.participant },
  scope: { thread },
  correlationId: 'agent-test',
})

const NoConfig = Schema.Struct({})

/**
 * One process lifetime on `home`: the local runtime (threads, runs, agent plan, mcp…) with this plugin under test. The
 * goals, decide, triggers and delegation builtins stay out: a plan in this suite runs its own steps, with no round
 * driver and no judge. The plans builtin is replaced by the plugin instance under test, so setup is the real one.
 */
export const session = <A, E>(input: { readonly home: string; readonly use: Effect.Effect<A, E, Kernel | Scope.Scope | SqlClient.SqlClient> }) => {
  const runtime = local({
    project: null,
    pluginLoad: 'off',
    builtins: [
      ...builtinPlugins.filter(entry => !['plans', 'goals', 'decide', 'triggers', 'delegation', 'advisor'].includes(entry.id)),
      builtin({ id: 'plans', description: 'Plans under test.', enabledByDefault: true, config: NoConfig, plugins: () => [plansPlugin()] }),
    ],
  })
  const environment = Layer.mergeAll(NodeServices.layer, ConfigProvider.layer(ConfigProvider.fromEnv({ env: { MAOCODE_HOME: input.home } })))
  return input.use.pipe(Effect.provideService(CurrentInvocation, alice), Effect.scoped, Effect.provide(runtime.pipe(Layer.provide(environment))))
}

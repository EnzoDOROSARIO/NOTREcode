import { contribute, defineOperation, definePlugin } from '@maocode/kernel'
import { Effect, Schema } from 'effect'
import { KeeperTurns } from './turns.ts'

/**
 * Internal: a `mao serve` that handed its port to a successor calls it before it drains. Every external CLI turn this
 * process follows through a keeper is marked handed over, so its scope detaches instead of stopping the CLI, and the
 * draining server stops waiting for those runs: the successor re-attaches to their keepers once this process is gone.
 */
export const agentExternalHandover = defineOperation({
  id: 'agent.external.handover',
  kind: 'mutation',
  description:
    'Internal: hands every external CLI turn this server follows through a keeper over to the next server, which re-attaches to their keepers; the CLIs keep running. Answers the runs handed over. The draining `mao serve` calls it; never call it otherwise.',
  input: Schema.Struct({}),
  output: Schema.Struct({ runIds: Schema.Array(Schema.String) }),
})

/** The one operation every runtime of this package shares, since their keeper turns share one registry per process. */
export const keeperPlugin = () =>
  definePlugin({
    id: 'agent-runtimes-keeper',
    version: '0.1.0',
    operations: [agentExternalHandover],
    setup: Effect.succeed([
      contribute(agentExternalHandover).impl({ name: 'keeper', run: () => Effect.sync(() => ({ runIds: [...KeeperTurns.handOver()] })) }),
    ]),
  })

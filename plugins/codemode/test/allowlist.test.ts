import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { agentsGet, agentTools } from '@notrecode/agent-loop/contracts'
import { contribute } from '@notrecode/kernel/contribution'
import { withInvocation } from '@notrecode/kernel/invocation'
import { layer } from '@notrecode/kernel/kernel'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { agent } from '@notrecode/kernel-test/invocation'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, Layer } from 'effect'
import { codeApi } from '../src/contracts.ts'
import { approvals, codemode, fixtures, makeLedger } from './harness.ts'

/**
 * agent-loop's tool set for agent `coder`: `math.add` in every model call, `notes.get` in its deferred catalog (found
 * through tools.search). The real agent-loop computes this from settings; here a plugin answers the same contract.
 */
const agentToolset = definePlugin({
  id: 'agent-toolset',
  version: '1.0.0',
  operations: [agentTools, agentsGet],
  setup: Effect.succeed([
    contribute(agentTools).impl({
      name: 'fixture',
      run: input =>
        Effect.succeed({
          agent: input.agent ?? 'coder',
          mode: 'deferred' as const,
          alwaysLoaded: [{ operationId: 'math.add', toolName: 'math_add' }],
          loaded: [],
          catalog: { size: 1, estimatedTokens: 40, ...(input.catalog === true ? { operations: ['notes.get'] } : {}) },
          offered: { tools: 1, estimatedTokens: 40 },
          oversized: [],
        }),
    }),
    contribute(agentsGet).impl({ name: 'fixture', run: () => Effect.die('agent.tools answers first') }),
  ]),
})

const asAgent = withInvocation(agent('agent:coder', { correlationId: 'allowlist-test' }))

describe('code mode allowlist for an agent that defers tools', () => {
  it.effect('a program may call the deferred catalog, while codemode.api declares only the tools in the model call', () =>
    Effect.gen(function* () {
      const ledger = yield* makeLedger
      const kernelLayer = layer([codemode(), fixtures(ledger), agentToolset], { approvalIssuer: approvals, approvalIssuers: ['codemode'] }).pipe(
        Layer.provide(Layer.mergeAll(SqlitePlatform.node({ filename: ':memory:' }), NodeServices.layer)),
        Layer.orDie,
      )
      const [declared, requested] = yield* Effect.flatMap(Effect.service(Kernel), kernel =>
        Effect.all([kernel.invoke(codeApi, {}).pipe(asAgent), kernel.invoke(codeApi, { operations: ['notes.get', 'ledger.bump'] }).pipe(asAgent)]),
      ).pipe(Effect.provide(kernelLayer))
      assert.deepStrictEqual(declared.operations, ['math.add'], 'the prompt carries the offered tools only, not the whole catalog')
      assert.deepStrictEqual(requested.operations, ['notes.get'], 'a catalog tool a search found is callable from a program')
      assert.deepStrictEqual(
        requested.skipped.map(entry => entry.operationId),
        ['ledger.bump'],
        'a tool outside the agent’s tools and catalog stays refused',
      )
    }),
  )
})

import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { agentCodexGuardHook } from '@notrecode/agent-runtime-contracts/accounts'
import { EventBuses } from '@notrecode/events-bus'
import { CallerGrant, CurrentInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect, Layer } from 'effect'
import { codexRuntime } from '../src/index.ts'

/** The Codex runtime's own registrations on `agent.codex.guardHook`, alone in a kernel: with no gateway no Codex starts. */
const guardHookOnly = definePlugin({
  id: 'codex-guard-hook-only',
  version: '1.0.0',
  operations: [agentCodexGuardHook],
  setup: codexRuntime({ binary: 'codex-not-installed' }).setup.pipe(
    Effect.map(list => list.filter(entry => 'operationId' in entry && entry.operationId === agentCodexGuardHook.id)),
    Effect.provide(Layer.mergeAll(NodeServices.layer, EventBuses.layerInProcess())),
  ),
})

const codexHome = '/nonexistent-codex-home'
const agent = { participant: { id: 'agent-1', kind: 'agent' as const }, scope: {}, correlationId: 't1' }
const service = { participant: { id: 'service-1', kind: 'service' as const }, scope: {}, correlationId: 't2' }

describe('agent.codex.guardHook', () => {
  it.effect('a person changes what Codex trusts, everyone else only reads it', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* makeKernel([guardHookOnly])
        const act = (action: 'status' | 'trust' | 'revoke') => kernel.invoke(agentCodexGuardHook, { codexHome, action })

        for (const caller of [agent, service]) {
          for (const action of ['trust', 'revoke'] as const) {
            const refused = yield* Effect.flip(act(action).pipe(Effect.provideService(CurrentInvocation, caller)))
            assert.strictEqual(refused._tag, 'OperationDenied', `${caller.participant.kind} ${action}`)
          }
          assert.strictEqual((yield* act('status').pipe(Effect.provideService(CurrentInvocation, caller))).state, 'notApplicable')
        }
        for (const action of ['status', 'trust', 'revoke'] as const) assert.strictEqual((yield* act(action)).state, 'notApplicable', action)
      }),
    ),
  )

  it.effect('a credential changes it only when the server granted it that account action by name', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* makeKernel([guardHookOnly])
        const act = (action: 'trust' | 'revoke') =>
          kernel.invoke(agentCodexGuardHook, { codexHome, action }).pipe(Effect.provideService(CallerGrant, new Set(['accounts.guardHook.trust'])))

        assert.strictEqual((yield* act('trust')).state, 'notApplicable')
        assert.strictEqual((yield* Effect.flip(act('revoke')))._tag, 'OperationDenied')
      }),
    ),
  )
})

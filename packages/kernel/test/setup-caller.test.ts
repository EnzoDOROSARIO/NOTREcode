import { assert, describe, it } from '@effect/vitest'
import { Effect, Schema } from 'effect'
import { contribute } from '../src/contribution.ts'
import { CallerGrant, CallerOwner, CurrentInvocation, type Invocation, withInvocation } from '../src/invocation.ts'
import { makeKernel } from '../src/kernel.ts'
import { defineOperation } from '../src/operation.ts'
import { definePlugin } from '../src/plugin.ts'

const whoCalls = defineOperation({
  id: 'caller.who',
  kind: 'query',
  input: Schema.Struct({}),
  output: Schema.Struct({ participant: Schema.String, grant: Schema.Array(Schema.String), owner: Schema.Boolean }),
  description: 'Who this call is from, as the plugin sees it',
})

/** A plugin that runs its operations on the services it was set up with, as one that needs the file system does. */
const keepsItsContext = definePlugin({
  id: 'keeps-its-context',
  version: '1.0.0',
  operations: [whoCalls],
  setup: Effect.gen(function* () {
    const services = yield* Effect.context()

    return [
      contribute(whoCalls).impl({
        name: 'who',
        run: () =>
          Effect.gen(function* () {
            const { participant } = yield* CurrentInvocation
            const grant = yield* CallerGrant

            return { participant: participant.id, grant: [...(grant ?? [])], owner: yield* CallerOwner }
          }).pipe(Effect.provideContext(services)),
      }),
    ]
  }),
})

const as = (id: string, kind: 'agent' | 'human'): Invocation => ({ participant: { id, kind }, scope: {}, correlationId: id })

describe('a plugin set up during a call', () => {
  it.effect('answers each later caller as that caller, not as the one whose call reloaded it', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* makeKernel([keepsItsContext])
        yield* kernel
          .refresh()
          .pipe(
            withInvocation(as('ada', 'human')),
            Effect.provideService(CallerOwner, true),
            Effect.provideService(CallerGrant, new Set(['plugins.configure'])),
          )
        const seen = yield* kernel.invoke(whoCalls, {}).pipe(withInvocation(as('agent:default', 'agent')))
        assert.deepStrictEqual(seen, { participant: 'agent:default', grant: [], owner: false })
      }),
    ),
  )
})

import * as NodeSocket from '@effect/platform-node/NodeSocket'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { type AnyOperation, defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect, Layer, Schema } from 'effect'
import { connect } from '../src/client.ts'
import { type Authenticated, layerStaticTokens, serve } from '../src/index.ts'

const alice: Authenticated = { participant: { id: 'alice', kind: 'human' }, scope: {} }

class StoreClosed extends Schema.TaggedError<StoreClosed>()('StoreClosed', { message: Schema.String }) {}

/** Registered as `AnyOperation`, so its impl can fail with an error the contract never declared, as on 2026-12-06. */
const notesGet = defineOperation({ id: 'notes.get', kind: 'query', input: Schema.Struct({}), output: Schema.String })
// oxlint-disable-next-line antislop/no-passthrough-variable -- the registry's erased view is what lets the impl fail with an undeclared error; the client keeps the typed contract
const erased: AnyOperation = notesGet

const store = definePlugin({
  id: 'store',
  version: '1.0.0',
  operations: [erased],
  setup: Effect.succeed([contribute(erased).impl({ name: 'impl', run: () => Effect.fail(new StoreClosed({ message: 'the store is closed' })) })]),
})

describe('an error the operation declares no Schema for', () => {
  it.layer(Layer.mergeAll(NodeSocket.layerWebSocketConstructor), { excludeTestServices: true })(it => {
    it.effect('names what the server said, and blames a version mismatch only when the contracts can differ', () =>
      Effect.gen(function* () {
        const kernel = yield* makeKernel([store])
        const server = yield* serve({ expose: ['notes.get'], port: 0 }).pipe(
          Effect.provideService(Kernel, kernel),
          Effect.provide(layerStaticTokens(new Map([['alice-token', alice]]))),
        )

        const current = yield* connect(server.wsUrl, { token: 'alice-token' })
        const same = yield* Effect.flip(current.invoke(notesGet, {}))
        assert.strictEqual(same._tag, 'ProtocolError')
        assert.include(same.message, 'the store is closed', 'the server error is in the message, not swallowed')
        assert.notInclude(same.hint ?? '', 'upgrade', 'matching contract fingerprints rule a version mismatch out')
        assert.include(same.hint ?? '', 'notre traces list --operation notes.get --errors', 'the hint says where the failure is recorded')

        // A version-1 server sends no fingerprints: the client cannot tell, so a mismatch stays a possible cause.
        const legacy = yield* connect(server.wsUrl, { token: 'alice-token', protocol: { min: 1, max: 1 } })
        const unknown = yield* Effect.flip(legacy.invoke(notesGet, {}))
        assert.include(unknown.hint ?? '', 'upgrade', 'without fingerprints the version hint stays')
      }),
    )
  })
})

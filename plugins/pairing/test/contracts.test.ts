import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Exposure, toolsExposed } from '@notrecode/runtime-contracts/exposure'
import { renderOutput } from '@notrecode/runtime-contracts/render'
import { Effect, Schema, Stream } from 'effect'
import {
  type PairingMethod,
  type PairingRequest,
  PairingFailure,
  pairingAccept,
  pairingDecide,
  pairingMethods,
  pairingOffer,
  pairingRequests,
  PairingUnknownMethod,
  pairingWatch,
} from '../src/contracts.ts'
import { pairingPlugin } from '../src/index.ts'

const fakeMethod: PairingMethod = { id: 'fake', label: 'Fake method', presents: ['code'], needsOwnerDecision: false }

const fakeRequest: PairingRequest = { id: 'request-1', method: 'fake', offer: 'fake-offer-1', name: 'Ada', code: 'K7QM-2XFD', did: null, createdAt: 1_000 }

/**
 * A method provider, the shape `link`, `code` and `invite` follow: it appends its row to `pairing.methods`, appends its
 * pending requests, and implements the method-scoped operations with a `normal` impl matched on its id. `default` is the
 * pairing plugin's own fallback, which is why a method never uses it.
 */
const fakeMethodPlugin = definePlugin({
  id: 'pairing-fake',
  version: '1.0.0',
  setup: Effect.succeed([
    contribute(pairingMethods).finalize({ name: 'fake', map: methods => Effect.succeed([...methods, fakeMethod]) }),
    contribute(pairingRequests).finalize({ name: 'fake', map: requests => Effect.succeed([...requests, fakeRequest]) }),
    contribute(pairingOffer).impl({
      name: 'fake',
      strength: 'normal',
      match: { keys: ['fake'] },
      run: () =>
        Effect.succeed({
          id: 'fake-offer-1',
          method: 'fake',
          expiresAt: 1_000,
          present: [{ kind: 'code' as const, value: 'K7QM-2XFD' }],
          reach: [{ _tag: 'Lan' as const, url: 'ws://192.168.1.10:5123' }],
        }),
    }),
    contribute(pairingAccept).impl({
      name: 'fake',
      strength: 'normal',
      match: { keys: ['fake'] },
      run: () =>
        Effect.succeed({
          installation: 'did:key:zFake',
          deviceId: 'device-1',
          sas: 'ABCD-EFGH',
          path: { kind: 'lan' as const, rttMs: 2 },
          credentials: 'secret:PAIRING_FAKE',
        }),
    }),
    contribute(pairingDecide).impl({
      name: 'fake',
      strength: 'normal',
      match: { keys: ['fake'] },
      run: input =>
        Effect.succeed({
          request: fakeRequest,
          decision: input.allow ? ('allowed' as const) : ('refused' as const),
          deviceId: input.allow ? 'device-1' : null,
        }),
    }),
    contribute(pairingWatch).impl({
      name: 'fake',
      strength: 'normal',
      match: { keys: ['fake'] },
      run: () =>
        Stream.make(
          { _tag: 'Waiting' as const },
          { _tag: 'Paired' as const, deviceId: 'device-1', sas: 'ABCD-EFGH', path: { kind: 'lan' as const, rttMs: 2 } },
        ),
    }),
  ]),
})

const offerInput = { method: 'fake', grant: { expose: ['@default'] } }

/** The `tools.exposed` seam the pairing plugin's exposures land on: this test owns the operation, not the mcp plugin. */
const exposedFixture = definePlugin({
  id: 'tools-exposed',
  version: '0.0.0',
  operations: [toolsExposed],
  setup: Effect.succeed([contribute(toolsExposed).impl({ name: 'fixture', run: () => Effect.succeed([]) })]),
})

const exposuresOf = (kernel: KernelShape) => kernel.invoke(toolsExposed, {})

describe('pairing contracts', () => {
  it.effect('lists no method until a plugin registers one, then its row', () =>
    Effect.gen(function* () {
      const alone = yield* makeKernel([pairingPlugin()])
      assert.deepStrictEqual(yield* alone.invoke(pairingMethods, {}), [])

      const kernel = yield* makeKernel([pairingPlugin(), fakeMethodPlugin])
      assert.deepStrictEqual(yield* kernel.invoke(pairingMethods, {}), [fakeMethod])
    }).pipe(Effect.scoped),
  )

  it.effect('routes a method-scoped operation to the impl matched on its method', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([pairingPlugin(), fakeMethodPlugin])
      const offer = yield* kernel.invoke(pairingOffer, offerInput)
      assert.strictEqual(offer.id, 'fake-offer-1')
      assert.deepStrictEqual(offer.present, [{ kind: 'code', value: 'K7QM-2XFD' }])

      const accepted = yield* kernel.invoke(pairingAccept, { method: 'fake', value: 'K7QM-2XFD', name: 'Ada' })
      assert.strictEqual(accepted.deviceId, 'device-1')
      assert.strictEqual(accepted.credentials, 'secret:PAIRING_FAKE')

      assert.deepStrictEqual(yield* kernel.invoke(pairingRequests, {}), [fakeRequest])
      const decided = yield* kernel.invoke(pairingDecide, { request: 'request-1', method: 'fake', allow: false, confirm: true })
      assert.deepStrictEqual([decided.decision, decided.deviceId], ['refused', null])

      const events = yield* kernel.stream(pairingWatch, { offer: 'fake-offer-1', method: 'fake' }).pipe(Stream.runCollect)
      assert.deepStrictEqual(
        [...events].map(event => event._tag),
        ['Waiting', 'Paired'],
      )
    }).pipe(Effect.scoped),
  )

  it.effect('refuses an unknown method with a typed failure naming the installed ones, and the fallback stays out of the way', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([pairingPlugin(), fakeMethodPlugin])
      const refused = yield* Effect.flip(kernel.invoke(pairingOffer, { ...offerInput, method: 'nope' }))
      assert.instanceOf(refused, PairingUnknownMethod)
      assert.strictEqual(refused._tag, 'PairingUnknownMethod')
      assert.include(refused.hint, '`pairing.methods` lists the installed ones')
      assert.deepStrictEqual(refused.known, ['fake'])
      assert.include(refused.message, 'nope')

      const accepted = yield* Effect.flip(kernel.invoke(pairingAccept, { method: 'nope', value: 'x', name: 'Ada' }))
      assert.strictEqual(accepted._tag, 'PairingUnknownMethod')
      const decided = yield* Effect.flip(kernel.invoke(pairingDecide, { request: 'request-1', method: 'nope', allow: true, confirm: true }))
      assert.strictEqual(decided._tag, 'PairingUnknownMethod')
      const watched = yield* Effect.flip(kernel.stream(pairingWatch, { offer: 'fake-offer-1', method: 'nope' }).pipe(Stream.runDrain))
      assert.strictEqual(watched._tag, 'PairingUnknownMethod')
    }).pipe(Effect.scoped),
  )

  it('keeps every input and output JSON-Schema encodable, so agents, MCP and the CLI keep the operations', () => {
    for (const operation of [pairingMethods, pairingOffer, pairingAccept, pairingRequests, pairingDecide, pairingWatch]) {
      assert.doesNotThrow(() => Schema.toJsonSchemaDocument(operation.input), `${operation.id} input`)
      assert.doesNotThrow(() => Schema.toJsonSchemaDocument(operation.output), `${operation.id} output`)
    }
    assert.doesNotThrow(() => Schema.toJsonSchemaDocument(PairingFailure))
  })

  it.effect('declares only valid exposures, and each render turns a real answer into lines', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([pairingPlugin(), fakeMethodPlugin, exposedFixture])
      const entries = yield* exposuresOf(kernel)
      // Only operation classifications: this plugin exposes no MCP resource.
      const classified = entries.flatMap(entry => (entry._tag === 'Resource' ? [] : [entry]))
      assert.deepStrictEqual(classified.map(entry => entry.operation).sort(), [
        'pairing.accept',
        'pairing.decide',
        'pairing.methods',
        'pairing.offer',
        'pairing.requests',
        'pairing.watch',
      ])
      const samples = new Map<string, Schema.Json>([
        ['pairing.methods', [fakeMethod]],
        ['pairing.offer', yield* kernel.invoke(pairingOffer, offerInput)],
        ['pairing.accept', yield* kernel.invoke(pairingAccept, { method: 'fake', value: 'K7QM-2XFD', name: 'Ada' })],
        ['pairing.requests', [fakeRequest]],
        ['pairing.decide', yield* kernel.invoke(pairingDecide, { request: 'request-1', method: 'fake', allow: true, confirm: true })],
      ])
      for (const entry of classified) {
        // The decode is what `tools.list` and the generated commands do: an entry the schema rejects generates nothing.
        assert.doesNotThrow(() => Schema.decodeSync(Exposure)(entry), entry.operation)
        if (entry._tag !== 'Tool' || entry.render === undefined) continue
        const rendered = renderOutput({ spec: entry.render, output: samples.get(entry.operation) })
        assert.isDefined(rendered, `${entry.operation} renders its own answer`)
        assert.isAbove(rendered?.lines.length ?? 0, 0, `${entry.operation} renders at least one line`)
      }
    }).pipe(Effect.scoped),
  )
})

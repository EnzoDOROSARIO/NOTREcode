import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { KeyIdentities } from '@maocode/federation/identity'
import { Bytes, relayCryptoLayer } from '@maocode/relay/channel'
import { Effect, Fiber, Layer } from 'effect'
import { makeLanCarrier } from '../src/carrier.ts'

/** A loopback listener on one machine: the LAN path without a network, which is what a test can drive. */
const loopback = { bindAddr: '127.0.0.1:0' }

const environment = Layer.mergeAll(NodeServices.layer, relayCryptoLayer)

describe('LAN carrier', () => {
  it.effect('proves the seed that restores to the identity itself', () =>
    Effect.gen(function* () {
      const identities = yield* KeyIdentities
      const installation = yield* identities.generate
      const restored = yield* identities.restore(installation.seed)
      assert.strictEqual(restored.did, installation.did, 'a saved seed restores the installation identity')
      const tampered = yield* identities.generate
      assert.notStrictEqual(tampered.did, installation.did)
      assert.isTrue((yield* identities.restore(installation.seed)).did === installation.did, 'and proves the same key')
    }).pipe(Effect.provide(environment)),
  )

  it.live(
    'runs over loopback: both sides prove the installation key, then records flow both ways',
    () =>
      Effect.gen(function* () {
        const carriers = makeLanCarrier(loopback)
        const identities = yield* KeyIdentities
        const installation = yield* identities.generate
        const listening = yield* carriers.listen({ identity: installation })
        assert.strictEqual(
          listening.reach.addresses[0],
          `127.0.0.1:${listening.reach.addresses[0]?.split(':')[1]}`,
          'loopback comes first: two installations on one machine',
        )
        assert.isTrue(
          listening.reach.addresses.every(address => /^\[[^\]]+\]:\d+$/u.test(address) || /^[^:]+:\d+$/u.test(address)),
          'every candidate is host:port',
        )
        const accepted = yield* Effect.forkIn(listening.accept, yield* Effect.scope)
        const client = yield* carriers.dial({ identity: installation, reach: listening.reach })
        const host = yield* Fiber.join(accepted)
        assert.strictEqual(client.path.kind, 'lan')
        assert.strictEqual(host.path.kind, 'lan')

        yield* client.send(Bytes.fromText('hello over the LAN'))
        assert.strictEqual(Bytes.toText(yield* host.receive), 'hello over the LAN', 'both sides prove the key, then the records flow')
        yield* host.send(Bytes.fromText('and back'))
        assert.strictEqual(Bytes.toText(yield* client.receive), 'and back')
      }).pipe(Effect.provide(environment)),
    { timeout: 10_000 },
  )
})

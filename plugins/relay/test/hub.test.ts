import { assert, describe, it } from '@effect/vitest'
import { Effect, Option } from 'effect'
import { Signature } from 'effect/crypto'
import { Base64Url } from 'effect/encoding'
import { relayCryptoLayer } from '../src/channel.ts'
import { decodeRelayFrame, encodeHostFrame, makeRelayHub, RelayCloseCodes, type RelayLimits, Rendezvous, rendezvousOf } from '../src/hub.ts'

const recordingPeer = () => {
  const sent: Array<string> = []
  const closed: Array<{ readonly code: number; readonly reason: string }> = []
  return { sent, closed, peer: { send: (text: string) => void sent.push(text), close: (code: number, reason: string) => void closed.push({ code, reason }) } }
}

const limits: RelayLimits = { maxFrameBytes: 512, maxClientsPerRoom: 2, maxBufferedBytes: 10, messagesPerSecond: 1, burst: 3 }

const keyPair = Effect.gen(function* () {
  const signature = yield* Signature.Signature
  const pair = yield* Effect.orDie(signature.generateKeyPair(Signature.ed25519))
  const publicKey = yield* Effect.orDie(Signature.toBytes(pair.publicKey))

  return { privateKey: pair.privateKey, publicKey, rendezvous: yield* rendezvousOf(publicKey) }
})

const challengeOf = (sent: ReadonlyArray<string>) => {
  const frame = Option.flatMap(Option.fromNullishOr(sent[0]), decodeRelayFrame)
  if (Option.isNone(frame) || frame.value._tag !== 'Challenge') throw new Error('no challenge')
  return frame.value.nonce
}

/** A host that answers its challenge with `signer`'s key on the `owner`'s rendezvous. */
const connectHost = (hub: ReturnType<typeof makeRelayHub>, owner: Effect.Success<typeof keyPair>, signer = owner) =>
  Effect.gen(function* () {
    const host = recordingPeer()
    const connection = yield* hub.connectHost(owner.rendezvous, host.peer)
    const signature = yield* Signature.Signature
    const sig = yield* Effect.orDie(signature.sign(signer.privateKey, Rendezvous.challengePayload(owner.rendezvous, challengeOf(host.sent))))
    yield* connection.receive(encodeHostFrame({ _tag: 'Auth', key: Base64Url.encode(signer.publicKey), sig: Base64Url.encode(sig) }))

    return { host, connection }
  })

describe('relay hub', () => {
  it.effect('lets only the holder of the installation key host its rendezvous', () =>
    Effect.gen(function* () {
      const hub = makeRelayHub(limits)
      const owner = yield* keyPair
      const intruder = yield* keyPair
      const refused = yield* connectHost(hub, owner, intruder)
      assert.deepStrictEqual(refused.host.closed, [{ code: RelayCloseCodes.unauthorized, reason: 'host challenge failed' }])
      const accepted = yield* connectHost(hub, owner)
      assert.deepStrictEqual(accepted.host.closed, [])
      assert.include(accepted.host.sent[1] ?? '', 'Ready')
    }).pipe(Effect.provide(relayCryptoLayer)),
  )

  it.effect('buffers a client until the host arrives, within maxBufferedBytes', () =>
    Effect.gen(function* () {
      const hub = makeRelayHub(limits)
      const owner = yield* keyPair
      const early = recordingPeer()
      const client = yield* hub.connectClient(owner.rendezvous, early.peer)
      if (Option.isNone(client)) throw new Error('refused')
      yield* client.value.receive('abcd')
      const { host } = yield* connectHost(hub, owner)
      assert.isTrue(host.sent.some(text => text.includes('"Open"')))
      assert.isTrue(host.sent.some(text => text.includes('"data":"abcd"')))

      const flood = recordingPeer()
      const other = makeRelayHub(limits)
      const waiting = yield* other.connectClient(owner.rendezvous, flood.peer)
      if (Option.isNone(waiting)) throw new Error('refused')
      yield* waiting.value.receive('123456')
      yield* waiting.value.receive('7890ab')
      assert.deepStrictEqual(
        flood.closed.map(close => close.code),
        [RelayCloseCodes.backlog],
      )
    }).pipe(Effect.provide(relayCryptoLayer)),
  )

  it.live('paces a peer past the rate limit instead of closing it, and closes a frame over the size cap', () =>
    Effect.gen(function* () {
      // 3 records in a burst, then 20/s: the fourth waits for its token on the loaded machine, but it always arrives.
      const hub = makeRelayHub({ ...limits, messagesPerSecond: 20 })
      const owner = yield* keyPair
      const { host } = yield* connectHost(hub, owner)
      const chatty = recordingPeer()
      const client = yield* hub.connectClient(owner.rendezvous, chatty.peer)
      if (Option.isNone(client)) throw new Error('refused')
      for (const text of ['a', 'b', 'c', 'd']) yield* client.value.receive(text)
      assert.deepStrictEqual(chatty.closed, [], 'a burst is paced, never closed')
      assert.deepStrictEqual(
        host.sent.flatMap(text => {
          const frame = decodeRelayFrame(text)
          return Option.isSome(frame) && frame.value._tag === 'Data' ? [frame.value.data] : []
        }),
        ['a', 'b', 'c', 'd'],
        'every record of the burst reaches the host, in order',
      )

      const large = recordingPeer()
      const second = yield* hub.connectClient(owner.rendezvous, large.peer)
      if (Option.isNone(second)) throw new Error('refused')
      yield* second.value.receive('x'.repeat(513))
      assert.deepStrictEqual(large.closed, [{ code: RelayCloseCodes.policy, reason: 'frame too large' }])

      const third = recordingPeer()
      assert.isTrue(Option.isNone(yield* hub.connectClient(owner.rendezvous, third.peer)))
      assert.deepStrictEqual(
        third.closed.map(close => close.code),
        [RelayCloseCodes.full],
      )
    }).pipe(Effect.provide(relayCryptoLayer)),
  )
})

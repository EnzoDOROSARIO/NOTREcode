import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Option, Ref } from 'effect'
import { Signature } from 'effect/crypto'
import { Base64Url } from 'effect/encoding'
import { Socket } from 'effect/socket'
import { relayCryptoLayer } from '../src/channel.ts'
import { decodeRelayFrame, encodeHostFrame, Rendezvous, rendezvousOf } from '../src/hub.ts'
import { serveRelay } from '../src/node.ts'

/**
 * The relay closes a connection that speaks faster than `messagesPerSecond` (200/s, burst 400) with 4108. For the
 * installation's own outbound socket that is one page load's worth of records: the close drops the host, and with it every
 * paired device and peer. A burst must be paced instead of killing the connection.
 */

/** What a raw WebSocket looks like to the test: batches of text frames in, frames out. */
const dial = (url: string) =>
  Effect.gen(function* () {
    const makeWebSocket = yield* Socket.WebSocketConstructor
    const socket = yield* Socket.fromWebSocket(
      Effect.acquireRelease(
        Effect.try({
          try: () => makeWebSocket(url),
          catch: cause => new Socket.SocketError({ reason: new Socket.SocketOpenError({ kind: 'Unknown', cause }) }),
        }),
        webSocket => Effect.sync(() => webSocket.close(1000)),
      ),
      { disableReconnects: true },
    )
    const reader = yield* Socket.readerString(socket)
    const writer = yield* socket.writer

    return { reader, writer }
  })

/** The close code a socket error carries, or 0 when it is anything else. */
const closeCode = (error: unknown) => (Socket.isSocketError(error) && error.reason._tag === 'SocketCloseError' ? error.reason.code : 0)

/** Reads whole text batches until `count` frames are collected; fails with the socket error that ended it. */
const readRecords = (reader: Effect.Effect<ReadonlyArray<string>, Socket.SocketError>, count: number) =>
  Effect.gen(function* () {
    const received: Array<string> = []
    while (received.length < count) received.push(...(yield* reader))

    return received
  })

const hostAddress = Effect.gen(function* () {
  const signature = yield* Signature.Signature
  const pair = yield* Effect.orDie(signature.generateKeyPair(Signature.ed25519))
  const publicKey = yield* Effect.orDie(Signature.toBytes(pair.publicKey))

  return { privateKey: pair.privateKey, publicKey, rendezvous: yield* rendezvousOf(publicKey) }
})

const recordCount = 600
/** The data a host frame carries; the hub hands it to the client untouched, so the test can compare every one. */
const payload = (index: number) => `record-${index}`

describe('the relay paces a burst instead of closing the installation', () => {
  // A loopback relay and two raw WebSockets: a real 600-record burst (one page load), paced through the hub's token
  // bucket rather than dropped. No kernel and no crypto beyond the host challenge, but the frames and close codes are real.
  it.live(
    'sends 600 records at once and receives all of them without a 4108',
    () =>
      Effect.gen(function* () {
        const relay = yield* serveRelay({})
        const address = yield* hostAddress

        const host = yield* dial(`${relay.wsUrl}/v1/rendezvous/${address.rendezvous}?role=host`)
        const challenge = Option.getOrThrow(decodeRelayFrame((yield* host.reader)[0] ?? ''))
        if (challenge._tag !== 'Challenge') return assert.fail('the relay did not send a challenge')
        const signature = yield* Signature.Signature
        const sig = yield* Effect.orDie(signature.sign(address.privateKey, Rendezvous.challengePayload(address.rendezvous, challenge.nonce)))
        yield* host.writer.write(encodeHostFrame({ _tag: 'Auth', key: Base64Url.encode(address.publicKey), sig: Base64Url.encode(sig) }))

        const answered = Option.getOrThrow(decodeRelayFrame((yield* host.reader)[0] ?? ''))
        assert.strictEqual(answered._tag, 'Ready')

        const client = yield* dial(`${relay.wsUrl}/v1/rendezvous/${address.rendezvous}?role=client`)
        const open = Option.getOrThrow(decodeRelayFrame((yield* host.reader)[0] ?? ''))
        if (open._tag !== 'Open') return assert.fail('the relay did not report the client')

        // The host's socket is only watched for a close: a 4108 here is the bug, and it takes every device down with it.
        const hostClosed = yield* Ref.make(Option.none<number>())
        yield* host.reader.pipe(
          Effect.forever,
          Effect.onError(error => Ref.set(hostClosed, Option.some(closeCode(error)))),
          Effect.forkScoped,
        )

        // One page load: every record queued in the same tick, never waiting for the previous one.
        yield* Effect.forEach(
          Array.from({ length: recordCount }, (_, index) => index),
          index => host.writer.write(encodeHostFrame({ _tag: 'Data', client: open.client, data: payload(index) })),
          { discard: true },
        )

        const received = yield* readRecords(client.reader, recordCount).pipe(Effect.timeoutOption('20 seconds'))
        if (Option.isNone(received)) return assert.fail(`only some records arrived; the host close code is ${Option.getOrThrow(yield* Ref.get(hostClosed))}`)
        assert.deepStrictEqual(
          received.value,
          Array.from({ length: recordCount }, (_, index) => payload(index)),
          'every record arrives, in order',
        )
        assert.isTrue(Option.isNone(yield* Ref.get(hostClosed)), 'the relay never closed the installation socket')
        assert.strictEqual((yield* relay.connections).host, 1, 'the installation holds one relay connection from start to end')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.provide(Socket.layerWebSocketConstructorGlobal), Effect.provide(relayCryptoLayer)),
    20_000,
  )
})

import { assert, describe, it } from '@effect/vitest'
import { KeyIdentities } from '@notrecode/federation/identity'
import { Effect, Exit } from 'effect'
import { acceptClient, Bytes, type SecureSession, startClient } from '../src/channel.ts'
import { relayCryptoLayer } from '../src/channel.ts'

const rendezvous = 'rendezvous-for-channel-tests-0001'

/** Collects the records one side sends, so a test can deliver, drop, replay, reorder or tamper with them. */
const wire = () => {
  const records: Array<Uint8Array> = []
  return { records, write: (record: Uint8Array) => Effect.sync(() => void records.push(record)) }
}

const handshake = (
  options: {
    readonly mode?: 'pair' | 'resume'
    readonly clientSecret?: Uint8Array
    readonly hostSecret?: Uint8Array
    readonly rekeyEvery?: number
    readonly hostRekeyEvery?: number
  } = {},
) =>
  Effect.gen(function* () {
    const identities = yield* KeyIdentities
    const installation = yield* identities.generate
    const mode = options.mode ?? 'resume'
    const pairing = mode === 'pair' ? { id: 'p_1', secret: options.clientSecret ?? new Uint8Array(32).fill(7) } : undefined
    const client = yield* startClient({ rendezvous, installationDid: installation.did, mode, pairing, rekeyEvery: options.rekeyEvery })
    const host = yield* acceptClient({
      hello: client.hello,
      rendezvous,
      identity: installation,
      rekeyEvery: options.hostRekeyEvery ?? options.rekeyEvery,
      pairingSecret: () => Effect.succeed(options.hostSecret ?? new Uint8Array(32).fill(7)),
    })
    const session = yield* client.finish(host.reply)

    return { installation, client: session, host: host.session, reply: host.reply, start: client }
  })

const send = (session: SecureSession, text: string) =>
  Effect.gen(function* () {
    const out = wire()
    yield* session.send(Bytes.fromText(text), out.write)

    const [record] = out.records
    if (record === undefined) throw new Error('no record written')
    return record
  })

describe('relay channel', () => {
  it.effect('derives matching keys both ways and binds both sides to one transcript', () =>
    Effect.gen(function* () {
      const { client, host } = yield* handshake()
      assert.strictEqual(client.transcriptHash, host.transcriptHash)
      assert.strictEqual(Bytes.toText(yield* host.open(yield* send(client, 'hello host'))), 'hello host')
      assert.strictEqual(Bytes.toText(yield* client.open(yield* send(host, 'hello device'))), 'hello device')
      const record = yield* send(client, 'secret frame')
      assert.isFalse(Bytes.toText(record).includes('secret frame'), 'a record never carries its plaintext')
    }).pipe(Effect.provide(relayCryptoLayer)),
  )

  it.effect('rejects a tampered record', () =>
    Effect.gen(function* () {
      const { client, host } = yield* handshake()
      const record = yield* send(client, 'transfer 1 coin')
      const tampered = Uint8Array.from(record)
      tampered[tampered.length - 1] = (tampered.at(-1) ?? 0) ^ 1
      const error = yield* Effect.flip(host.open(tampered))
      assert.strictEqual(error.reason, 'tampered')
    }).pipe(Effect.provide(relayCryptoLayer)),
  )

  it.effect('rejects a replayed, a skipped and a reflected record', () =>
    Effect.gen(function* () {
      const { client, host } = yield* handshake()
      const first = yield* send(client, 'one')
      const second = yield* send(client, 'two')
      const third = yield* send(client, 'three')
      yield* host.open(first)
      assert.strictEqual((yield* Effect.flip(host.open(first))).reason, 'replayed')
      assert.strictEqual((yield* Effect.flip(host.open(third))).reason, 'replayed', 'a skipped counter ends the session too')
      yield* host.open(second)
      // A record the device sent, bounced back at the device: its direction key differs, so it never authenticates.
      const echo = yield* send(client, 'echo')
      yield* client.open(yield* send(host, 'from host'))
      assert.isTrue(Exit.isFailure(yield* Effect.exit(client.open(echo))))
    }).pipe(Effect.provide(relayCryptoLayer)),
  )

  it.effect('refuses an installation that is not the pinned did', () =>
    Effect.gen(function* () {
      const identities = yield* KeyIdentities
      const pinned = yield* identities.generate
      const impostor = yield* identities.generate
      const client = yield* startClient({ rendezvous, installationDid: pinned.did, mode: 'resume' })
      const relayed = yield* acceptClient({ hello: client.hello, rendezvous, identity: impostor, pairingSecret: () => Effect.succeed(undefined) })
      const error = yield* Effect.flip(client.finish(relayed.reply))
      assert.strictEqual(error.reason, 'handshake')
      assert.include(error.message, 'not the paired')
    }).pipe(Effect.provide(relayCryptoLayer)),
  )

  it.effect('refuses a host answer whose ephemeral key was swapped on the way', () =>
    Effect.gen(function* () {
      const { start, reply } = yield* handshake()
      const swapped = yield* handshake()
      const forged = JSON.parse(Bytes.toText(reply))
      forged.e = JSON.parse(Bytes.toText(swapped.reply)).e
      const error = yield* Effect.flip(start.finish(Bytes.fromText(JSON.stringify(forged))))
      assert.include(error.message, 'signature does not match')
    }).pipe(Effect.provide(relayCryptoLayer)),
  )

  it.effect('a wrong pairing secret gives keys the installation cannot open', () =>
    Effect.gen(function* () {
      const { client, host } = yield* handshake({ mode: 'pair', clientSecret: new Uint8Array(32).fill(1), hostSecret: new Uint8Array(32).fill(2) })
      const error = yield* Effect.flip(host.open(yield* send(client, 'Pair')))
      assert.strictEqual(error.reason, 'tampered')
    }).pipe(Effect.provide(relayCryptoLayer)),
  )

  it.effect('ratchets the key every rekeyEvery records, in step on both sides', () =>
    Effect.gen(function* () {
      const { client, host } = yield* handshake({ rekeyEvery: 2 })
      for (const message of ['a', 'b', 'c', 'd', 'e', 'f', 'g']) assert.strictEqual(Bytes.toText(yield* host.open(yield* send(client, message))), message)
      // A host that does not ratchet opens records 0 and 1, then refuses record 2: the sender's key really changed there.
      const skewed = yield* handshake({ rekeyEvery: 2, hostRekeyEvery: 1_000 })
      yield* skewed.host.open(yield* send(skewed.client, 'a'))
      yield* skewed.host.open(yield* send(skewed.client, 'b'))
      assert.strictEqual((yield* Effect.flip(skewed.host.open(yield* send(skewed.client, 'c')))).reason, 'tampered')
    }).pipe(Effect.provide(relayCryptoLayer)),
  )
})

import { Effect } from 'effect'
import { Mac } from 'effect/crypto'
import { Base64Url } from 'effect/encoding'

/** The LAN carrier's wire format and key proof, in one place so the listener and the dialer cannot drift. */
export const LanFraming = {
  /** The largest record the 2-byte header can frame: handshake JSON and sealed frames stay far under it. */
  maxRecordBytes: 65_535,
  /** How many header bytes every framed record spends. */
  headerBytes: 2,
  /** Prefixes the record with its length, or refuses one that does not fit the header. */
  frameRecord: (record: Uint8Array): Uint8Array => {
    if (record.length > LanFraming.maxRecordBytes)
      throw new RangeError(`a ${record.length}-byte record exceeds the ${LanFraming.headerBytes}-byte frame (${LanFraming.maxRecordBytes} bytes)`)
    const frame = new Uint8Array(LanFraming.headerBytes + record.length)
    new DataView(frame.buffer).setUint16(0, record.length, false)
    frame.set(record, LanFraming.headerBytes)
    return frame
  },
  /** The length a frame announces, read off its first two bytes. */
  framedLength: (header: Uint8Array): number => new DataView(header.buffer, header.byteOffset, LanFraming.headerBytes).getUint16(0, false),
  /**
   * The words a peer proves: who proves, the listener's fresh nonce, and the candidate address the dialer used. Both ends
   * see that address the same way (the listener cannot: a kernel labels the source port differently), so the dialer's line
   * carries it and both sides hash it.
   */
  helloMaterial: (options: { readonly prover: string; readonly address: string; readonly nonce: string }): string =>
    `maocode-lan/1 ${options.prover} ${options.address} ${options.nonce}`,
  /** The keyed hash both ends prove: HMAC-SHA-256 under the installation seed, base64url. */
  tagOf: (options: { readonly seed: Uint8Array; readonly hello: string }) =>
    Effect.gen(function* () {
      const mac = yield* Mac.Mac
      const key = yield* Mac.key(Mac.hmacSha256, options.seed)
      // A key of any non-empty length signs: a seed that cannot is a defect of the installation key, never a peer's fault.
      return Base64Url.encode(yield* mac.sign(key, new TextEncoder().encode(options.hello)).pipe(Effect.orDie))
    }),
  /** Whether `tag` is the tag `seed` gives for `hello`, compared in constant time by the primitive. */
  tagHolds: (options: { readonly seed: Uint8Array; readonly hello: string; readonly tag: string }) =>
    Effect.gen(function* () {
      const mac = yield* Mac.Mac
      const key = yield* Mac.key(Mac.hmacSha256, options.seed).pipe(Effect.orDie)
      const decoded = Base64Url.decode(options.tag)
      if (decoded._tag === 'Failure') return false
      return yield* mac.verify(key, decoded.success, new TextEncoder().encode(options.hello)).pipe(Effect.orDie)
    }),
  /** 16 random bytes, base64url: the nonce that makes every connection's proof its own. */
  nonceOf: (random: { readonly randomBytes: (count: number) => Effect.Effect<Uint8Array> }): Effect.Effect<string> =>
    Effect.map(random.randomBytes(16), Base64Url.encode),
}

export const maxRecordBytes = LanFraming.maxRecordBytes
export const headerBytes = LanFraming.headerBytes
export const frameRecord = LanFraming.frameRecord
export const framedLength = LanFraming.framedLength
export const helloMaterial = LanFraming.helloMaterial
export const tagOf = LanFraming.tagOf
export const tagHolds = LanFraming.tagHolds
export const nonceSource = LanFraming.nonceOf

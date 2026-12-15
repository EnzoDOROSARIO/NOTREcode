import { Effect, Schema } from 'effect'
import { ProtocolError } from './errors.ts'

/**
 * Frame compression: the transport half of the payload decision [`verification/bench/payload/README.md`](../../../verification/bench/payload/README.md)
 * settles, and the one place a frame can get smaller without changing what an operation sends.
 *
 * What the bench measured on a 10 000-message thread: the whole-history `Element` frame is 8.9 MB of JSON text and
 * deflating it is 13 % of that, but a codec costs +110 to +210 ms of server CPU per open and makes the browser's decode
 * *slower*, because inflating 9 MB costs what parsing it saved. So the bench recommends "send less, then compress
 * nothing": page the thread first (`messages.watch`'s `tail`, landed), and reach for a codec only on a frame that must
 * stay large. This module is that second half, and it is a setting, off by default, so a server that never turns it on
 * pays one string comparison per frame.
 *
 * Two things make it a shape change and not only a codec:
 *
 * - a compressed frame is a **binary** WebSocket frame with a magic header and a codec id, never JSON text holding
 *   base64 (which would hand back a third of the saving). The frame type alone tells a reader which shape it has, so text
 *   frames stay exactly what they were.
 * - a peer that did not negotiate a codec keeps receiving text, byte for byte what it received before: compression is
 *   opt-in on both ends, so an older client is never sent a frame it cannot read.
 */

/** Codecs this module writes. `deflate-raw` is what WebSocket `permessage-deflate` carries, and what `CompressionStream`
 * gives a Node host and a browser with no dependency and no `node:*` import. */
const frameCodecs = ['deflate-raw'] as const
type FrameCodec = (typeof frameCodecs)[number]

const codecChoices = ['off', ...frameCodecs] as const

/**
 * The transport setting (`TransportOptions.frameCompression`): absent means `defaultFrameCompression`, and both fields
 * are plain data, so an installation, a project or a plugin can set them from configuration.
 */
export const FrameCompressionSetting = Schema.Struct({
  /** `off` writes every frame as JSON text, which is what a peer from before this setting reads. */
  codec: Schema.Literals(codecChoices),
  /**
   * Frames below this many UTF-8 bytes — the bytes the frame occupies on the wire, not the characters a string holds —
   * stay text. The bench stops paying below about a megabyte ("Compression stops paying once the frame is small"), so
   * that is the floor a server gets unless it says otherwise; a server that must keep sending a large first page lowers
   * it.
   */
  minFrameBytes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
})
export type FrameCompressionSetting = typeof FrameCompressionSetting.Type

/**
 * What a server does when nobody configures it: text frames, no encoder, nothing to negotiate. A frame that must stay
 * large is the one case worth a codec, and that is a decision an operator makes, not a default.
 */
export const defaultFrameCompression: FrameCompressionSetting = { codec: 'off', minFrameBytes: 1024 * 1024 }

/**
 * What one first page of a thread may weigh on the wire: the bench's recommended first-page candidates are
 * `page-previews` at 23 kB and a deflated `page` at 14 kB, so 32 KiB holds either with room for a page that still carries
 * bodies. An uncompressed page of a long thread is 80 kB, and the unbounded frame a client without `tail` asks for is
 * 8.9 MB, which is the frame this budget exists to keep off the socket.
 */
export const firstPageByteTarget = 32 * 1024

/** `MC` and an envelope version, then one byte naming the codec: a binary frame this module wrote, never JSON text. */
const magic = Uint8Array.of(0x4d, 0x43, 0x01)

const codecIds = { 'deflate-raw': 1 } satisfies Record<FrameCodec, number>

const codecOfId = (id: number): FrameCodec | undefined => (id === codecIds['deflate-raw'] ? 'deflate-raw' : undefined)

/** What the peer said about compression in `Hello`/`Welcome`. A peer that speaks an older protocol never negotiated. */
export interface FrameCompressionPeer {
  /** True only when the handshake agreed on a codec; false keeps every frame text, whatever the setting says. */
  readonly negotiated: boolean
}

const encoder = new TextEncoder()
const decoder = new TextDecoder()

/**
 * The most UTF-8 bytes one UTF-16 code unit can become: three for a BMP code point, and a surrogate pair is two units
 * for four bytes. Multiplying a string's length by it bounds the frame without encoding anything.
 */
const maxBytesPerUnit = 3

/** A frame that goes out compressed: the codec, and the exact bytes it is deflated from. */
interface CompressedFrame {
  readonly codec: FrameCodec
  readonly bytes: Uint8Array<ArrayBuffer>
}

/**
 * The codec this frame goes out with and the buffer it is written from, or `undefined` for text. The floor is measured
 * on the encoded UTF-8 bytes, never on `text.length`: the two agree only for ASCII, and a page of accented, Cyrillic or
 * CJK text is two to three times the bytes of the units that hold it, so a length check would leave a frame that is over
 * the floor uncompressed and a frame that is under it compressed.
 */
const frameFor = (setting: FrameCompressionSetting, peer: FrameCompressionPeer, text: string): CompressedFrame | undefined => {
  const codec = setting.codec
  if (codec === 'off' || !peer.negotiated) return undefined
  // Definitely small: no encoding can make a frame under `minFrameBytes / 3` reach the floor, so it stays text with no
  // encoder pass at all.
  if (text.length * maxBytesPerUnit < setting.minFrameBytes) return undefined
  const bytes = encoder.encode(text)
  return bytes.byteLength >= setting.minFrameBytes ? { codec, bytes } : undefined
}

/**
 * The codec this frame goes out with, or `undefined` for text. Allocates nothing when the setting is off, the peer did
 * not negotiate, or the frame is too short to reach the floor; a host that then writes the frame calls `compress`, which
 * encodes once instead of twice.
 */
const codecFor = (setting: FrameCompressionSetting, peer: FrameCompressionPeer, text: string): FrameCodec | undefined => frameFor(setting, peer, text)?.codec

/**
 * Run bytes through a platform transform. The consumer is attached before the first write: a large write with nobody
 * reading the other end fills the transform's queue and never settles, which a 9 MB frame reaches immediately.
 */
const through = async (bytes: Uint8Array<ArrayBuffer>, stream: CompressionStream | DecompressionStream): Promise<Uint8Array<ArrayBuffer>> => {
  const drained = new Response(stream.readable).arrayBuffer()
  const writer = stream.writable.getWriter()
  await writer.write(bytes)
  await writer.close()
  return new Uint8Array(await drained)
}

/** The binary frame this module writes: the magic header, the codec id, then the deflated bytes of the frame it is given. */
const envelope = async (frame: CompressedFrame): Promise<Uint8Array<ArrayBuffer>> => {
  const body = await through(frame.bytes, new CompressionStream(frame.codec))
  const header = Uint8Array.of(...magic, codecIds[frame.codec])
  const out = new Uint8Array(header.length + body.byteLength)
  out.set(header, 0)
  out.set(body, header.length)
  return out
}

/** Whether a frame on the socket is this module's binary shape, read from its header alone. */
const isCompressed = (frame: string | Uint8Array): frame is Uint8Array => {
  if (typeof frame === 'string' || frame.length <= magic.length) return false
  for (let index = 0; index < magic.length; index++) if (frame[index] !== magic[index]) return false
  return true
}

const unreadable = (message: string, detail?: string) =>
  new ProtocolError({
    message: detail === undefined ? message : `${message} (${detail})`,
    kind: 'version',
    hint: 'Upgrade client and server to the same notrecode version, or set frameCompression.codec to off on the server so every frame goes out as JSON text.',
  })

/**
 * The text of one frame: a text frame comes back as it is, a binary frame this module wrote is inflated, and a binary
 * frame nobody here wrote is refused with the recovery path instead of being parsed as JSON.
 */
const decompress = (frame: string | Uint8Array<ArrayBuffer>): Effect.Effect<string, ProtocolError> => {
  if (typeof frame === 'string') return Effect.succeed(frame)
  if (!isCompressed(frame)) return Effect.fail(unreadable('the peer sent a binary frame that is not a compressed notrecode frame'))
  const codec = codecOfId(frame[magic.length] ?? 0)
  if (codec === undefined) return Effect.fail(unreadable(`the peer sent a frame compressed with codec ${frame[magic.length]}, which this build does not read`))
  // `slice` rather than `subarray`: the transform takes an `ArrayBuffer`-backed view, which only a copy guarantees.
  const body = frame.slice(magic.length + 1)
  return Effect.tryPromise({
    try: async () => decoder.decode(await through(body, new DecompressionStream(codec))),
    catch: cause => unreadable('the peer sent a compressed frame that did not inflate', String(cause)),
  })
}

/**
 * One outgoing frame: the same text when the setting is off, the peer did not negotiate, or the frame is under the byte
 * floor; the binary envelope otherwise, deflated from the one buffer the floor was measured on. With the setting off
 * this resolves without suspending, so the fast path stays the frame it always was.
 */
const compress = (setting: FrameCompressionSetting, peer: FrameCompressionPeer, text: string): Effect.Effect<string | Uint8Array<ArrayBuffer>> => {
  const frame = frameFor(setting, peer, text)
  return frame === undefined ? Effect.succeed(text) : Effect.promise(() => envelope(frame))
}

/**
 * The seam a host calls on both sides of the socket: `compress` on the writer, `decompress` on the reader, and `codecFor`
 * when it decides whether to allocate a frame at all.
 */
export const FrameCompression = {
  compress,
  decompress,
  isCompressed,
  codecFor,
}

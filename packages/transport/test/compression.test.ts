import { assert, describe, it } from '@effect/vitest'
import { Effect, Option, Schema } from 'effect'
import {
  defaultFrameCompression,
  firstPageByteTarget,
  type FrameCompressionPeer,
  type FrameCompressionSetting,
  FrameCompression,
  FrameCompressionSetting as FrameCompressionSettingSchema,
} from '../src/compression.ts'
import { decodeServerFrame, encodeServerFrame } from '../src/protocol.ts'

/**
 * The payload bench's first page, on the wire: what `messages.watch` sends when a long thread opens, before and after the
 * frame is compressed. The fixture below is `verification/bench/payload/transcripts.ts` in miniature — the same generator, the same
 * seed and the same mix of prompts, answers and tool results, at the 10 000 messages the bench measures — so the bytes
 * here are the bytes the bench weighs, built in-process instead of read from its gitignored cache.
 */

interface ToolCallPart {
  readonly _tag: 'ToolCall'
  readonly callId: string
  readonly tool: string
  readonly input: { readonly path: string }
}

interface ToolResultPart {
  readonly _tag: 'ToolResult'
  readonly callId: string
  readonly output: { readonly path: string; readonly content: string; readonly startLine: number; readonly totalLines: number }
  readonly isError: boolean
}

interface TextPart {
  readonly _tag: 'Text'
  readonly text: string
}

type Part = TextPart | ToolCallPart | ToolResultPart

interface BenchMessage {
  readonly id: string
  readonly thread: string
  readonly seq: number
  readonly parts: ReadonlyArray<Part>
  readonly author: { readonly id: string; readonly kind: 'human' | 'agent'; readonly installation: null }
  readonly onBehalfOf: null
  readonly correlationId: string
  readonly at: number
}

const files = ['packages/transport/src/server.ts', 'packages/transport/src/client.ts', 'plugins/threads/src/contracts.ts', 'AGENTS.md'] as const

const prompts = [
  'Open the transport server and tell me how a WebSocket frame is decoded.',
  'Why does the client resubscribe after a lag?',
  'What does messages.watch send when the thread already has history?',
  'ok',
  'Which file holds the connection limits?',
] as const

const answers = [
  'The server decodes one frame per WebSocket message, so the whole history of a thread arrives as a single element of the snapshot stream and the browser has to parse it before it can draw anything.',
  'Because the server ends a stream whose consumer fell behind: the client resubscribes from the last cursor it received, which is cheaper than holding an unbounded buffer on the server.',
  'It sends every message after the input cursor in one Snapshot element, then one Delta per new message. Resuming with the last cursor replays nothing.',
] as const

/** Deterministic, like the bench: the same fixture, byte for byte, on every run. */
const random = (seed: number) => () => {
  seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648
  return seed / 2_147_483_648
}

const pick = <A>(values: ReadonlyArray<A>, next: () => number): A => values[Math.floor(next() * values.length)]!

/** A source file's lines, numbered the way `fs.read` prints them: the bulk of what a real tool result carries. */
const numbered = (lines: ReadonlyArray<string>, limit: number) =>
  lines
    .slice(0, limit)
    .map((line, index) => `${index + 1}: ${line}`)
    .join('\n')

const sourceLines = Array.from({ length: 240 }, (_unused, index) => `  const field${index} = yield* Schema.decodeUnknownEffect(SomeSchema)(${index})`)

const messages = (count: number): ReadonlyArray<BenchMessage> => {
  const next = random(7)
  const now = 1_795_900_000_000
  const human = { id: 'local', kind: 'human' as const, installation: null }
  const agent = { id: 'agent:builder', kind: 'agent' as const, installation: null }
  const built: Array<BenchMessage> = []
  const post = (author: BenchMessage['author'], parts: ReadonlyArray<Part>) => {
    const seq = built.length + 1
    built.push({
      id: `m${seq}`,
      thread: 'th-long',
      seq,
      parts: [...parts],
      author,
      onBehalfOf: null,
      correlationId: `turn-${Math.ceil(seq / 4)}`,
      at: now + seq * 1_000,
    })
  }
  while (built.length < count) {
    post(human, [{ _tag: 'Text', text: pick(prompts, next) }])
    for (let step = 0; step < 3 && built.length < count; step++) {
      if (next() < 0.55 && built.length + 2 <= count) {
        const file = pick(files, next)
        const callId = `call-${built.length}`
        post(agent, [{ _tag: 'ToolCall', callId, tool: 'read', input: { path: file } }])
        const long = next() < 0.01
        const endLine = long ? sourceLines.length : 10 + Math.floor(next() * 30)
        post(agent, [
          {
            _tag: 'ToolResult',
            callId,
            output: { path: file, content: numbered(sourceLines, endLine), startLine: 1, totalLines: sourceLines.length },
            isError: false,
          },
        ])
        continue
      }
      post(agent, [{ _tag: 'Text', text: pick(answers, next) }])
    }
  }
  return built
}

const thread = messages(10_000)
/** The newest hundred messages: the page `messages.watch` opens a thread on when it is given a `tail`. */
const page = thread.slice(-100)

const snapshot = (kept: ReadonlyArray<BenchMessage>) => ({ _tag: 'Snapshot', thread: 'th-long', messages: [...kept], cursor: kept.length })

/** The exact text `messages.watch` puts in one `Element` frame for a snapshot of `kept`. */
const frame = (kept: ReadonlyArray<BenchMessage>) => encodeServerFrame({ _tag: 'Element', id: 'watch-1', output: snapshot(kept), cursor: String(kept.length) })

const utf8 = new TextEncoder()

const encoded = (setting: FrameCompressionSetting, peer: FrameCompressionPeer, text: string) => FrameCompression.compress(setting, peer, text)

const negotiated: FrameCompressionPeer = { negotiated: true }
const legacy: FrameCompressionPeer = { negotiated: false }
/** The codec on, and no size floor: this is what a server that must send a large first page turns on. */
const compressing: FrameCompressionSetting = { codec: 'deflate-raw', minFrameBytes: 0 }

describe('frame compression', () => {
  it.effect('a first page fits the recommended byte target once the frame is compressed, and decodes to the same value', () =>
    Effect.gen(function* () {
      const whole = frame(thread)
      const firstPage = frame(page)
      assert.isAbove(utf8.encode(whole).byteLength, 8_000_000, 'the unbounded frame is the 8.9 MB one the bench measures')
      assert.isAbove(utf8.encode(firstPage).byteLength, firstPageByteTarget, 'one page of it is still over the target today')

      const compressed = yield* encoded(compressing, negotiated, firstPage)
      if (!FrameCompression.isCompressed(compressed)) assert.fail('a compressed frame is the binary shape, so a text frame stays JSON')
      assert.isBelow(compressed.byteLength, firstPageByteTarget, 'the decoded frame is under the target')

      const decoded = yield* FrameCompression.decompress(compressed)
      assert.strictEqual(decoded, firstPage, 'the bytes decode to the frame the server encoded')
      assert.deepStrictEqual(yield* decodeServerFrame(decoded), yield* decodeServerFrame(firstPage))
    }),
  )

  it('with the setting off the frame is the same text, encoded without an encoder', () => {
    assert.strictEqual(defaultFrameCompression.codec, 'off')
    const firstPage = frame(page)
    // `runSync` is the claim: off allocates nothing async, so a server that never turns the setting on pays one branch.
    const sent = Effect.runSync(encoded(defaultFrameCompression, negotiated, firstPage))
    assert.strictEqual(sent, firstPage)
    assert.isFalse(FrameCompression.isCompressed(sent))
  })

  it('a peer that did not negotiate keeps JSON text even when the server turns the codec on', () => {
    const firstPage = frame(page)
    assert.strictEqual(Effect.runSync(encoded(compressing, legacy, firstPage)), firstPage)
  })

  it('a frame below the size a codec pays for stays text', () => {
    const floor: FrameCompressionSetting = { codec: 'deflate-raw', minFrameBytes: 1024 * 1024 }
    assert.strictEqual(Effect.runSync(encoded(floor, negotiated, frame(page))), frame(page))
  })

  /**
   * The floor is a byte floor, so it has to be measured in the bytes a frame takes on the wire. `text.length` is UTF-16
   * units, and a page of accented, Cyrillic or CJK text is two to three times the bytes of the units that hold it: the
   * two fixtures here are 512 units and 1024 bytes, one per unit and one per code point.
   */
  const multibyte = 'é'.repeat(512)
  /** One code point, two UTF-16 units, four bytes: the same bound, at the other end of the encoding. */
  const astral = '🙂'.repeat(256)

  it.effect('a frame of multibyte text is measured in the bytes it sends, so it compresses at a floor its UTF-16 length hides', () =>
    Effect.gen(function* () {
      assert.strictEqual(multibyte.length, 512, 'the fixture is under the floor by UTF-16 units')
      assert.strictEqual(utf8.encode(multibyte).byteLength, 1024, 'and exactly at the floor by the bytes it occupies')
      const atFloor: FrameCompressionSetting = { codec: 'deflate-raw', minFrameBytes: 1024 }

      const compressed = yield* encoded(atFloor, negotiated, multibyte)
      if (!FrameCompression.isCompressed(compressed)) assert.fail('the frame is at the floor in the bytes it sends, so it compresses')
      assert.strictEqual(yield* FrameCompression.decompress(compressed), multibyte, 'and decodes to the exact text that went in')
      assert.strictEqual(FrameCompression.codecFor(atFloor, negotiated, multibyte), 'deflate-raw', 'the seam decides on the same bytes')

      assert.strictEqual(astral.length, 512, 'a surrogate pair is two units for four bytes, so the bound holds for it too')
      assert.strictEqual(utf8.encode(astral).byteLength, 1024)
      const pairCompressed = yield* encoded(atFloor, negotiated, astral)
      if (!FrameCompression.isCompressed(pairCompressed)) assert.fail('a frame of astral text is measured in bytes as well')
      assert.strictEqual(yield* FrameCompression.decompress(pairCompressed), astral)
    }),
  )

  it('one byte below the floor the same text stays JSON text, byte for byte', () => {
    const below: FrameCompressionSetting = { codec: 'deflate-raw', minFrameBytes: 1025 }
    assert.strictEqual(Effect.runSync(encoded(below, negotiated, multibyte)), multibyte)
    assert.isUndefined(FrameCompression.codecFor(below, negotiated, multibyte))
  })

  it('multibyte text keeps the backward paths as they were: off and unnegotiated send the same string', () => {
    assert.strictEqual(Effect.runSync(encoded({ codec: 'off', minFrameBytes: 0 }, negotiated, multibyte)), multibyte)
    assert.strictEqual(Effect.runSync(encoded({ codec: 'deflate-raw', minFrameBytes: 0 }, legacy, multibyte)), multibyte)
    assert.isUndefined(FrameCompression.codecFor({ codec: 'off', minFrameBytes: 0 }, negotiated, multibyte))
    assert.isUndefined(FrameCompression.codecFor({ codec: 'deflate-raw', minFrameBytes: 0 }, legacy, multibyte))
  })

  it.effect('a compressed frame names its codec in the frame header, and a foreign binary frame is refused with a way out', () =>
    Effect.gen(function* () {
      const compressed = yield* encoded(compressing, negotiated, frame(page))
      assert.isTrue(FrameCompression.isCompressed(compressed))
      const refused = yield* Effect.flip(FrameCompression.decompress(Uint8Array.of(0x4d, 0x43, 0x09, 0x00)))
      assert.strictEqual(refused._tag, 'ProtocolError')
      assert.include(refused.hint, 'frameCompression')
    }),
  )

  it('the setting is the transport contract: every codec this module writes, and no other', () => {
    assert.isTrue(Schema.is(FrameCompressionSettingSchema)(compressing))
    assert.isTrue(Schema.is(FrameCompressionSettingSchema)(defaultFrameCompression))
    assert.isTrue(Option.isNone(Schema.decodeUnknownOption(FrameCompressionSettingSchema)({ codec: 'brotli', minFrameBytes: 0 })))
  })
})

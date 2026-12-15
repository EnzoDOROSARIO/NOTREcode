import { Effect, Schema } from 'effect'
import type { Message, MessagePart } from '../../../plugins/threads/src/contracts.ts'
import { MessagesEvent } from '../../../plugins/threads/src/contracts.ts'
import { decodeServerFrame, encodeServerFrame } from '../../../packages/transport/src/protocol.ts'

/**
 * The candidates the payload bench weighs: one shape of a `messages.watch` snapshot, then one codec over it.
 *
 * The shape decides the bytes before compression. `json` is what the transport sends today: one `Element` frame holding
 * a `Snapshot` of every message. `columnar` transposes the same messages into parallel arrays with interned strings.
 * `previews` keeps only what a list draws, leaving bodies to a page fetched later. `page` is today's shape with the
 * newest hundred messages instead of all of them, and `resume` is today's shape after a cursor, the delta of a second
 * open.
 *
 * The codec decides the bytes after the shape: `identity`, `deflate-raw` (what WebSocket `permessage-deflate` carries)
 * or `gzip`. Both come from `CompressionStream` / `DecompressionStream`, a platform primitive in Node and in a browser,
 * so a number here is reachable on both sides with no dependency and no `node:*` import.
 */

export type Shape = 'json' | 'columnar' | 'previews' | 'page' | 'page-previews' | 'resume'
export type Codec = 'identity' | 'deflate-raw' | 'gzip'

export interface Candidate {
  readonly shape: Shape
  readonly codec: Codec
}

const messagesEventCodec = Schema.toCodecJson(MessagesEvent)
const encoder = new TextEncoder()
const decoder = new TextDecoder()

/** The exact bytes `messages.watch` puts in one `Element` frame for a snapshot of `messages`. */
const snapshotFrame = (thread: string, messages: ReadonlyArray<Message>): string => {
  const output = Schema.encodeSync(messagesEventCodec)({ _tag: 'Snapshot', thread, messages: [...messages], cursor: messages.length })
  return encodeServerFrame({ _tag: 'Element', id: 'watch-1', output, cursor: String(messages.length) })
}

/** One part as a header carries it: its kind, a preview, and how many bytes the body it stands for holds. */
interface PreviewPart {
  readonly k: 'T' | 'C' | 'R' | 'A' | 'X'
  /** The preview: the first characters of a text or tool output. */
  readonly p?: string
  /** The body's length in characters, so a list can say what it is not showing. */
  readonly n?: number
  readonly c?: string
  readonly t?: string
  readonly i?: Schema.Json
  readonly e?: boolean
  readonly u?: string
  readonly m?: string
  readonly x?: string
}

/** One message as a list draws it, before its bodies arrive. */
export interface PreviewHead {
  readonly id: string
  readonly seq: number
  readonly a: string
  readonly at: number
  readonly c: string
  readonly p: ReadonlyArray<PreviewPart>
}

/** A header per message, as a list draws it: identity, who, when, and a preview of each part. */
const previewOf = (message: Message): ReadonlyArray<PreviewPart> =>
  message.parts.map((part): PreviewPart => {
    switch (part._tag) {
      case 'Text':
        return { k: 'T', p: part.text.slice(0, 160), n: part.text.length }
      case 'ToolCall':
        return { k: 'C', c: part.callId, t: part.tool, i: part.input }
      case 'ToolResult': {
        const text = typeof part.output === 'string' ? part.output : JSON.stringify(part.output)
        return { k: 'R', c: part.callId, p: text.slice(0, 160), n: text.length, e: part.isError }
      }
      case 'AttachmentRef':
        return { k: 'A', u: part.uri, m: part.mediaType, n: part.size ?? 0 }
      case 'Extension':
        return { k: 'X', x: part.kind, n: JSON.stringify(part.data).length }
    }
  })

/**
 * Structure of arrays: every field a column, every repeated string interned once. A reader rebuilds the thread from the
 * same columns in one pass, and the repeated answers of a long transcript stop being repeated bytes.
 */
const columnar = (thread: string, messages: ReadonlyArray<Message>) => {
  const authors = new Map<string, number>()
  const authorIds: Array<string> = []
  const strings = new Map<string, number>()
  const interned: Array<string> = []
  const intern = (value: string) => {
    const found = strings.get(value)
    if (found !== undefined) return found
    const index = interned.push(value) - 1
    strings.set(value, index)
    return index
  }
  const author = (value: string) => {
    const found = authors.get(value)
    if (found !== undefined) return found
    const index = authorIds.push(value) - 1
    authors.set(value, index)
    return index
  }
  return {
    v: 1,
    thread,
    cursor: messages.length,
    authorIds,
    interned,
    ids: messages.map(message => message.id),
    seqs: messages.map(message => message.seq),
    authors: messages.map(message => author(message.author.id)),
    correlations: messages.map(message => intern(message.correlationId)),
    at: messages.map(message => message.at),
    parts: messages.map(message =>
      message.parts.map(part =>
        part._tag === 'Text'
          ? ['T', intern(part.text)]
          : part._tag === 'ToolCall'
            ? ['C', part.callId, part.tool, JSON.stringify(part.input)]
            : part._tag === 'ToolResult'
              ? ['R', part.callId, typeof part.output === 'string' ? part.output : JSON.stringify(part.output), part.isError ? 1 : 0]
              : part._tag === 'AttachmentRef'
                ? ['A', part.uri, part.mediaType, part.size ?? 0]
                : ['X', part.kind, JSON.stringify(part.data)],
      ),
    ),
  }
}

const previews = (thread: string, messages: ReadonlyArray<Message>) => ({
  v: 1,
  thread,
  cursor: messages.length,
  next: messages.length > 100 ? 100 : null,
  heads: messages.map(message => ({
    id: message.id,
    seq: message.seq,
    a: message.author.id,
    at: message.at,
    c: message.correlationId,
    p: previewOf(message),
  })),
})

/** The newest hundred messages: the page a thread opens on when it pages. */
const pageSize = 100
const newest = (messages: ReadonlyArray<Message>) => messages.slice(-pageSize)

const shapeBytes = (shape: Shape, thread: string, messages: ReadonlyArray<Message>): Uint8Array<ArrayBuffer> => {
  switch (shape) {
    case 'json':
      return encoder.encode(snapshotFrame(thread, messages))
    case 'columnar':
      return encoder.encode(JSON.stringify(columnar(thread, messages)))
    case 'previews':
      return encoder.encode(JSON.stringify(previews(thread, messages)))
    case 'page':
      return encoder.encode(snapshotFrame(thread, newest(messages)))
    case 'page-previews':
      return encoder.encode(JSON.stringify(previews(thread, newest(messages))))
    case 'resume':
      return encoder.encode(snapshotFrame(thread, messages.slice(-20)))
  }
}

const through = async (bytes: Uint8Array<ArrayBuffer>, stream: CompressionStream | DecompressionStream): Promise<Uint8Array<ArrayBuffer>> => {
  // Drain before writing: a 9 MB write with nobody reading the other end fills the transform's queue and never settles.
  const drained = new Response(stream.readable).arrayBuffer()
  const writer = stream.writable.getWriter()
  await writer.write(bytes)
  await writer.close()
  return new Uint8Array(await drained)
}

const compress = (codec: Codec, bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> =>
  codec === 'identity' ? Promise.resolve(bytes) : through(bytes, new CompressionStream(codec === 'deflate-raw' ? 'deflate-raw' : 'gzip'))

const decompress = (codec: Codec, bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> =>
  codec === 'identity' ? Promise.resolve(bytes) : through(bytes, new DecompressionStream(codec === 'deflate-raw' ? 'deflate-raw' : 'gzip'))

const encode = async (candidate: Candidate, thread: string, messages: ReadonlyArray<Message>): Promise<Uint8Array<ArrayBuffer>> =>
  compress(candidate.codec, shapeBytes(candidate.shape, thread, messages))

interface SnapshotOutput {
  readonly _tag: 'Snapshot'
  readonly thread: string
  readonly messages: ReadonlyArray<Message>
}

interface Decoded {
  readonly thread: string
  /** What the view draws; empty for a previews shape, which draws its headers and fetches bodies later. */
  readonly messages: ReadonlyArray<Message>
  /** One header per message the frame describes. */
  readonly heads: ReadonlyArray<Message | PreviewHead>
}

// SAFETY: a part payload was written by `JSON.stringify` in `columnar`, so it parses back to the JSON it came from.
const parseJson = (text: string): Schema.Json => JSON.parse(text) as Schema.Json

const decode = async (candidate: Candidate, bytes: Uint8Array<ArrayBuffer>): Promise<Decoded> => {
  const raw = await decompress(candidate.codec, bytes)
  switch (candidate.shape) {
    case 'json':
    case 'page':
    case 'resume': {
      const frame = await Effect.runPromise(decodeServerFrame(decoder.decode(raw)))
      if (frame._tag !== 'Element') throw new Error(`expected an Element frame, got ${frame._tag}`)
      // SAFETY: the kernel encoded this element with the operation's own codec, so it holds a Snapshot — and a bench that
      // invented a shape here would weigh bytes no client ever receives.
      const output = frame.output as SnapshotOutput
      return { thread: output.thread, messages: output.messages, heads: output.messages }
    }
    case 'columnar': {
      // SAFETY: what `shapeBytes` wrote with `JSON.stringify(columnar(...))`, read back by the encoder that wrote it.
      const document = JSON.parse(decoder.decode(raw)) as ReturnType<typeof columnar>
      const messages = document.ids.map((id, index): Message => {
        const parts = (document.parts[index] ?? []).map((part): MessagePart => {
          switch (part[0]) {
            case 'T':
              return { _tag: 'Text', text: document.interned[Number(part[1])] ?? '' }
            case 'C':
              return { _tag: 'ToolCall', callId: String(part[1]), tool: String(part[2]), input: parseJson(String(part[3])) }
            case 'R':
              return { _tag: 'ToolResult', callId: String(part[1]), output: String(part[2]), isError: part[3] === 1 }
            case 'A':
              return { _tag: 'AttachmentRef', uri: String(part[1]), mediaType: String(part[2]), size: Number(part[3]) }
            default:
              return { _tag: 'Extension', kind: String(part[1]), data: parseJson(String(part[2])) }
          }
        })
        return {
          id,
          thread: document.thread,
          seq: document.seqs[index] ?? index + 1,
          parts,
          author: { id: document.authorIds[document.authors[index] ?? 0] ?? 'unknown', kind: 'human', installation: null },
          onBehalfOf: null,
          correlationId: document.interned[document.correlations[index] ?? 0] ?? '',
          at: document.at[index] ?? 0,
        }
      })
      return { thread: document.thread, messages, heads: messages }
    }
    case 'previews':
    case 'page-previews': {
      // SAFETY: what `shapeBytes` wrote with `JSON.stringify(previews(...))`, read back by the encoder that wrote it.
      const document = JSON.parse(decoder.decode(raw)) as ReturnType<typeof previews>
      return { thread: document.thread, messages: [], heads: document.heads }
    }
  }
}

/** One frame of a thread, in one shape and one codec: what a bench builds, sends and reads. */
export class Wire {
  static readonly shapeBytes = shapeBytes
  static readonly encode = encode
  static readonly decode = decode
}

import { Effect, Schema } from 'effect'

/**
 * The portal channel's wire format, carried one record per carrier record: `[u8 type][u32 stream][payload]`, big-endian.
 * A record is small (16 KiB by default) so it fits the iroh carrier's 65 535-byte cap once its framing and encryption
 * are added: the mux splits a body into `Data` records and coalesces a response that fits into one `HeadFull` record.
 */
export const recordKind = {
  /** A new exchange: the request head, then `Body`* and `BodyEnd`. */
  open: 1,
  body: 2,
  bodyEnd: 3,
  /** The response head, followed by `Data`* and `End`; `HeadFull` carries a head and body that fit one record. */
  head: 4,
  headFull: 5,
  data: 6,
  end: 7,
  /** The stream failed: `{ reason }`, a diagnostic the other side turns into an error. */
  reset: 8,
  wsText: 9,
  wsBinary: 10,
  /** `{ code, reason }`: one side of a WebSocket closed. */
  wsClose: 11,
  /** Credit granted for response bytes on that stream: a u32 count of bytes the sender may now write. */
  window: 12,
} as const

export type RecordKind = keyof typeof recordKind

const kindOf = (code: number): RecordKind | undefined => {
  for (const [name, each] of Object.entries(recordKind)) {
    if (each !== code) continue
    // SAFETY: `name` is a key of `recordKind`, whose keys are exactly the RecordKind literals.
    return name as RecordKind
  }
  return undefined
}

/** The smallest and largest record the relay's portal channel can carry before its own framing and encryption. */
export const defaultMaxPayload = 16 * 1024

/** `[u8 type][u32 stream]`, before the payload. */
const headerBytes = 5

/** WebSocket close codes a peer may report; 1005 is "no status received", which a proxy passes on as-is. */
const CloseCode = Schema.Int.check(Schema.isBetween({ minimum: 1_000, maximum: 4_999 }))

const Headers = Schema.Record(Schema.String, Schema.String)

export const PortalOpenRequest = Schema.Struct({
  method: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(16)),
  /** Path plus query, exactly as the browser sent it. */
  path: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(8_192)),
  headers: Headers,
  upgrade: Schema.Boolean,
  protocols: Schema.Array(Schema.String),
})
export type PortalOpenRequest = typeof PortalOpenRequest.Type

export const PortalHead = Schema.Struct({
  status: Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 599 })),
  headers: Headers,
})
export type PortalHead = typeof PortalHead.Type

export const PortalWsClose = Schema.Struct({
  code: CloseCode,
  reason: Schema.String.check(Schema.isMaxLength(123)),
})
export type PortalWsClose = typeof PortalWsClose.Type

const OpenJson = Schema.fromJsonString(PortalOpenRequest)
const HeadJson = Schema.fromJsonString(PortalHead)
const ResetJson = Schema.fromJsonString(Schema.Struct({ reason: Schema.String.check(Schema.isMaxLength(500)) }))
const WsCloseJson = Schema.fromJsonString(PortalWsClose)

/** One WebSocket frame on a portal stream; text and binary stay distinct, as Vite's HMR client expects. */
export type PortalWsFrame =
  | { readonly _tag: 'Text'; readonly text: string }
  | { readonly _tag: 'Binary'; readonly bytes: Uint8Array }
  | ({ readonly _tag: 'Close' } & PortalWsClose)

export type PortalWireRecord =
  | { readonly _tag: 'Open'; readonly stream: number; readonly request: PortalOpenRequest }
  | { readonly _tag: 'Body'; readonly stream: number; readonly bytes: Uint8Array }
  | { readonly _tag: 'BodyEnd'; readonly stream: number }
  | { readonly _tag: 'Head'; readonly stream: number; readonly head: PortalHead }
  | { readonly _tag: 'HeadFull'; readonly stream: number; readonly head: PortalHead; readonly bytes: Uint8Array }
  | { readonly _tag: 'Data'; readonly stream: number; readonly bytes: Uint8Array }
  | { readonly _tag: 'End'; readonly stream: number }
  | { readonly _tag: 'Reset'; readonly stream: number; readonly reason: string }
  | { readonly _tag: 'WsText'; readonly stream: number; readonly text: string }
  | { readonly _tag: 'WsBinary'; readonly stream: number; readonly bytes: Uint8Array }
  | { readonly _tag: 'WsClose'; readonly stream: number; readonly close: PortalWsClose }
  | { readonly _tag: 'Window'; readonly stream: number; readonly bytes: number }

/** A record this side will not read or write, before anything is sent or acted on. */
export class PortalWireInvalid extends Schema.TaggedError<PortalWireInvalid>()('PortalWireInvalid', {
  reason: Schema.Literals(['too-large', 'unknown-type', 'reserved-stream', 'truncated', 'malformed', 'unexpected']),
  message: Schema.String,
  hint: Schema.String,
}) {}

const invalid = (reason: PortalWireInvalid['reason'], message: string) =>
  new PortalWireInvalid({
    reason,
    message,
    hint: 'Reconnect the portal; if it recurs, update maocode on both installations so they speak the same wire format.',
  })

const tooLarge = (bytes: number, maxPayload: number) => invalid('too-large', `a portal record of ${bytes} bytes exceeds the ${maxPayload}-byte channel limit`)

const encoder = new TextEncoder()
const decoder = new TextDecoder()

const concat = (left: Uint8Array, right: Uint8Array) => {
  const out = new Uint8Array(left.length + right.length)
  out.set(left)
  out.set(right, left.length)
  return out
}

const windowBytes = (bytes: number) => {
  const out = new Uint8Array(4)
  new DataView(out.buffer).setUint32(0, bytes)
  return out
}

/** The payload bytes of one record; "builds" means encoding the JSON payloads through their Schemas. */
const payloadOf = (record: PortalWireRecord): Uint8Array => {
  switch (record._tag) {
    case 'Open':
      return encoder.encode(Schema.encodeSync(OpenJson)(record.request))
    case 'Body':
    case 'Data':
    case 'WsBinary':
      return record.bytes
    case 'Head':
      return encoder.encode(Schema.encodeSync(HeadJson)(record.head))
    case 'HeadFull': {
      const head = encoder.encode(Schema.encodeSync(HeadJson)(record.head))
      const header = new Uint8Array(2)
      new DataView(header.buffer).setUint16(0, head.length)
      return concat(concat(header, head), record.bytes)
    }
    case 'End':
    case 'BodyEnd':
      return new Uint8Array(0)
    case 'Reset':
      return encoder.encode(Schema.encodeSync(ResetJson)({ reason: record.reason }))
    case 'WsText':
      return encoder.encode(record.text)
    case 'WsClose':
      return encoder.encode(Schema.encodeSync(WsCloseJson)(record.close))
    case 'Window':
      return windowBytes(record.bytes)
  }
}

const codeOf = {
  Open: recordKind.open,
  Body: recordKind.body,
  BodyEnd: recordKind.bodyEnd,
  Head: recordKind.head,
  HeadFull: recordKind.headFull,
  Data: recordKind.data,
  End: recordKind.end,
  Reset: recordKind.reset,
  WsText: recordKind.wsText,
  WsBinary: recordKind.wsBinary,
  WsClose: recordKind.wsClose,
  Window: recordKind.window,
} satisfies { readonly [K in PortalWireRecord['_tag']]: number }

/** Frames one record, refusing what the other side would reject instead of sending it. */
export const encodeWire = (
  record: PortalWireRecord,
  options: { readonly maxPayload?: number | undefined } = {},
): Effect.Effect<Uint8Array, PortalWireInvalid> =>
  Effect.suspend(() => {
    const maxPayload = options.maxPayload ?? defaultMaxPayload
    if (record._tag === 'Window' && (record.bytes < 0 || record.bytes > 0xffff_ffff))
      return Effect.fail(invalid('malformed', `a ${record.bytes}-byte window does not fit the 32-bit credit field`))
    const payload = payloadOf(record)
    const total = headerBytes + payload.length
    if (total > maxPayload) return Effect.fail(tooLarge(total, maxPayload))
    const out = new Uint8Array(total)
    out[0] = codeOf[record._tag]
    new DataView(out.buffer).setUint32(1, record.stream)
    out.set(payload, headerBytes)
    return Effect.succeed(out)
  })

const jsonFailure = (kind: RecordKind) => invalid('malformed', `the ${kind} record's JSON payload does not match the portal protocol`)

const decodeJson = <A>(kind: RecordKind, payload: Uint8Array, schema: Schema.Codec<A, string>): Effect.Effect<A, PortalWireInvalid> =>
  Effect.suspend(() => {
    const result = Schema.decodeUnknownResult(schema)(decoder.decode(payload))
    return result._tag === 'Success' ? Effect.succeed(result.success) : Effect.fail(jsonFailure(kind))
  })

/** Reads one record, failing on an unknown type, the reserved stream 0, or a payload over the budget. */
export const decodeWire = (bytes: Uint8Array, options: { readonly maxPayload?: number | undefined } = {}): Effect.Effect<PortalWireRecord, PortalWireInvalid> =>
  Effect.suspend((): Effect.Effect<PortalWireRecord, PortalWireInvalid> => {
    const maxPayload = options.maxPayload ?? defaultMaxPayload
    if (bytes.length > maxPayload) return Effect.fail(tooLarge(bytes.length, maxPayload))
    if (bytes.length < headerBytes) return Effect.fail(invalid('truncated', `a ${bytes.length}-byte record is shorter than its 5-byte header`))
    const code = bytes[0]
    if (code === undefined) return Effect.fail(invalid('truncated', 'the record carries no type byte'))
    const kind = kindOf(code)
    if (kind === undefined) return Effect.fail(invalid('unknown-type', `unknown portal record type ${code}`))
    const stream = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(1)
    if (stream === 0) return Effect.fail(invalid('reserved-stream', 'stream 0 is reserved and addresses no stream'))
    const payload = bytes.subarray(headerBytes)
    switch (kind) {
      case 'open':
        return Effect.map(decodeJson<PortalOpenRequest>(kind, payload, OpenJson), request => ({ _tag: 'Open', stream, request }) as const)
      case 'body':
        return Effect.succeed({ _tag: 'Body', stream, bytes: payload } as const)
      case 'bodyEnd':
        return Effect.succeed({ _tag: 'BodyEnd', stream } as const)
      case 'head':
        return Effect.map(decodeJson<PortalHead>(kind, payload, HeadJson), head => ({ _tag: 'Head', stream, head }) as const)
      case 'headFull': {
        if (payload.length < 2) return Effect.fail(invalid('truncated', 'a HeadFull record carries no head length'))
        const headLength = new DataView(payload.buffer, payload.byteOffset, 2).getUint16(0)
        if (payload.length < 2 + headLength) return Effect.fail(invalid('truncated', 'a HeadFull record is shorter than its head length'))
        return Effect.map(
          decodeJson<PortalHead>(kind, payload.subarray(2, 2 + headLength), HeadJson),
          head =>
            ({
              _tag: 'HeadFull',
              stream,
              head,
              bytes: payload.subarray(2 + headLength),
            }) as const,
        )
      }
      case 'data':
        return Effect.succeed({ _tag: 'Data', stream, bytes: payload } as const)
      case 'end':
        return Effect.succeed({ _tag: 'End', stream } as const)
      case 'reset':
        return Effect.map(decodeJson<{ reason: string }>(kind, payload, ResetJson), ({ reason }) => ({ _tag: 'Reset', stream, reason }) as const)
      case 'wsText':
        return Effect.succeed({ _tag: 'WsText', stream, text: decoder.decode(payload) } as const)
      case 'wsBinary':
        return Effect.succeed({ _tag: 'WsBinary', stream, bytes: payload } as const)
      case 'wsClose':
        return Effect.map(decodeJson<PortalWsClose>(kind, payload, WsCloseJson), close => ({ _tag: 'WsClose', stream, close }) as const)
      case 'window':
        if (payload.length !== 4) return Effect.fail(invalid('malformed', 'a Window record carries exactly four bytes'))
        return Effect.succeed({ _tag: 'Window', stream, bytes: new DataView(payload.buffer, payload.byteOffset, 4).getUint32(0) } as const)
    }
  })

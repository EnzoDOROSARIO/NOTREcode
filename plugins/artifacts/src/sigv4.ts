import { Effect } from 'effect'
import { Digest, Mac } from 'effect/crypto'
import { Hex } from 'effect/encoding'

/**
 * AWS Signature Version 4, the signing R2 and S3 accept, on `effect/crypto` (`Mac`/`Digest`) alone: no `node:crypto`, so
 * the same code signs from a Durable Object, a browser or Node. The published `get-vanilla` case of
 * `aws-sig-v4-test-suite` pins canonicalization, the credential scope and the key derivation (`test/sigv4.test.ts`).
 */
export interface SignRequestInput {
  readonly method: string
  readonly url: string | URL
  /** Extra headers to sign, such as `x-amz-content-sha256`. `host` and `x-amz-date` are added when absent. */
  readonly headers?: Readonly<Record<string, string>> | undefined
  /** Hex SHA-256 of the request body: `x-amz-content-sha256` for S3, the empty body's hash otherwise. */
  readonly payloadHash: string
  readonly region: string
  readonly service: string
  readonly accessKeyId: string
  readonly secretAccessKey: string
  /** The time the request is signed at; ignored when `headers` carries `x-amz-date`. */
  readonly now: Date
}

export interface SignedRequest {
  /** The headers to send: the signed set (lowercased) plus `authorization`. */
  readonly headers: Readonly<Record<string, string>>
}

/** The same credentials as {@link SignRequestInput}, for a URL whose signature travels in its query string. */
export interface PresignInput {
  readonly method: string
  readonly url: string | URL
  /**
   * Extra headers the signature covers, such as `content-type`, so the URL is valid only for a body of that type. The
   * caller must send each one with exactly this value. `host` is always signed and filled in from the URL.
   */
  readonly headers?: Readonly<Record<string, string>> | undefined
  readonly region: string
  readonly service: string
  readonly accessKeyId: string
  readonly secretAccessKey: string
  /** The time the URL is signed at: the start of its validity, and where `expiresAt` counts from. */
  readonly now: Date
  /** How long the URL stays valid, in seconds; rounded and clamped to 1…{@link maxPresignSeconds}. */
  readonly expiresSeconds: number
}

/** What {@link presign} answers: the URL to send, the headers it pins, and when it stops being valid. */
interface PresignedRequest {
  /** The whole URL to send, query signature included. */
  readonly url: string
  /** The headers the caller must send verbatim (minus `host`, which an HTTP client sets itself). */
  readonly headers: Readonly<Record<string, string>>
  /** Epoch milliseconds after which the signature stops being accepted. */
  readonly expiresAt: number
}

/** What a presigned URL carries instead of a body hash: the S3 API's own marker for "signed without the payload". */
const unsignedPayload = 'UNSIGNED-PAYLOAD'

/** The longest lifetime the AWS SigV4 presigning scheme accepts: one week. */
const maxPresignSeconds = 604_800

const algorithm = 'AWS4-HMAC-SHA256'

const utf8 = new TextEncoder()

/** `20150830T123600Z`: the AWS timestamp form, seconds precision. */
const amzDateOf = (now: Date) =>
  now
    .toISOString()
    .replace(/[-:]/gu, '')
    .replace(/\.\d+Z$/u, 'Z')

/** RFC 3986 percent-encoding, which AWS requires on each path segment (a bare `encodeURIComponent` leaves `!'()*`). */
const encodeSegment = (value: string) => encodeURIComponent(value).replace(/[!'()*]/gu, character => `%${character.charCodeAt(0).toString(16).toUpperCase()}`)

const canonicalUriOf = (url: URL) => url.pathname.split('/').map(encodeSegment).join('/')

const canonicalQueryOf = (url: URL, exclude?: string | undefined) =>
  [...url.searchParams.entries()]
    .filter(([name]) => name !== exclude)
    .map(([name, value]) => [encodeSegment(name), encodeSegment(value)] as const)
    .sort(([leftName, leftValue], [rightName, rightValue]) =>
      leftName === rightName ? leftValue.localeCompare(rightValue) : leftName.localeCompare(rightName),
    )
    .map(([name, value]) => `${name}=${value}`)
    .join('&')

const signedOf = (headers: Record<string, string>): SignedRequest => ({ headers })

/** One header value as AWS canonicalizes it: trimmed, inner runs of whitespace collapsed. */
const normalizeValue = (value: string) => value.trim().replace(/\s+/gu, ' ')

/** The canonical header block: the signed names, sorted, one `name:value` line each, as AWS hashes them. */
const canonicalHeadersOf = (headers: Readonly<Record<string, string>>) =>
  Object.keys(headers)
    .sort()
    .map(name => `${name}:${headers[name] ?? ''}\n`)
    .join('')

/** The HMAC chain AWS derives one day's signing key with, from the secret up to the service key. */
const signingKeyOf = Effect.fn('sigv4 signing key')(function* (input: {
  readonly secretAccessKey: string
  readonly date: string
  readonly region: string
  readonly service: string
}) {
  const mac = yield* Mac.Mac
  const hmac = (key: Uint8Array, data: string) => Effect.flatMap(Mac.key(Mac.hmacSha256, key), hmacKey => mac.sign(hmacKey, utf8.encode(data)))
  const dateKey = yield* hmac(utf8.encode(`AWS4${input.secretAccessKey}`), input.date)
  const regionKey = yield* hmac(dateKey, input.region)
  const serviceKey = yield* hmac(regionKey, input.service)
  return yield* hmac(serviceKey, 'aws4_request')
})

/** The hex signature of one canonical request: SHA-256 of the string to sign, HMAC'd with the day's key. */
const signatureOf = Effect.fn('sigv4 signature')(function* (input: {
  readonly canonicalRequest: string
  readonly amzDate: string
  readonly scope: string
  readonly signingKey: Uint8Array
}) {
  const digest = yield* Digest.Digest
  const mac = yield* Mac.Mac
  const stringToSign = [algorithm, input.amzDate, input.scope, yield* digest.digestHex(Digest.sha256, utf8.encode(input.canonicalRequest))].join('\n')
  return Hex.encode(yield* mac.sign(yield* Mac.key(Mac.hmacSha256, input.signingKey), utf8.encode(stringToSign)))
})

/** Length-checked, accumulate-XOR comparison: a wrong signature costs the same as a right one whatever it shares. */
const sameString = (left: string, right: string) => {
  if (left.length !== right.length) return false
  let difference = 0
  for (let index = 0; index < left.length; index++) difference |= left.charCodeAt(index) ^ right.charCodeAt(index)
  return difference === 0
}

export const signRequest = Effect.fn('sigv4 sign request')(function* (input: SignRequestInput) {
  const url = input.url instanceof URL ? input.url : new URL(input.url)
  const amzDate = input.headers?.['x-amz-date'] ?? amzDateOf(input.now)
  const headers = { host: url.host, ...input.headers, 'x-amz-date': amzDate }
  const canonical: Record<string, string> = Object.fromEntries(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), normalizeValue(value)]))
  const names = Object.keys(canonical).sort()
  const signedHeaders = names.join(';')
  const canonicalRequest = [
    input.method.toUpperCase(),
    canonicalUriOf(url),
    canonicalQueryOf(url),
    canonicalHeadersOf(canonical),
    signedHeaders,
    input.payloadHash,
  ].join('\n')

  const date = amzDate.slice(0, 8)
  const scope = `${date}/${input.region}/${input.service}/aws4_request`
  const signingKey = yield* signingKeyOf({ secretAccessKey: input.secretAccessKey, date, region: input.region, service: input.service })
  const signature = yield* signatureOf({ canonicalRequest, amzDate, scope, signingKey })

  const authorization = `${algorithm} Credential=${input.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`

  return signedOf({ ...canonical, authorization })
})

/**
 * The same signature as {@link signRequest}, carried in the URL's query string instead of an `authorization` header, so
 * a client can upload or download straight from the storage service without ever holding the credentials: what R2 and S3
 * accept as a presigned URL. The payload is declared `UNSIGNED-PAYLOAD`, so the signature covers the method, the path,
 * the query, the signed headers and the expiry, and nothing else. `headers` is what the caller must send verbatim (a
 * pinned `content-type`, say); every one of them is part of the signature, so a different value is refused by the store.
 */
export const presign = Effect.fn('sigv4 presign')(function* (input: PresignInput) {
  const url = input.url instanceof URL ? new URL(input.url) : new URL(input.url)
  const expires = Math.min(Math.max(Math.round(input.expiresSeconds), 1), maxPresignSeconds)
  const amzDate = amzDateOf(input.now)
  const date = amzDate.slice(0, 8)
  const scope = `${date}/${input.region}/${input.service}/aws4_request`
  const sent = Object.fromEntries(Object.entries(input.headers ?? {}).map(([name, value]) => [name.toLowerCase(), value] as const))
  const signed = { host: url.host, ...sent }
  url.searchParams.set('X-Amz-Algorithm', algorithm)
  url.searchParams.set('X-Amz-Credential', `${input.accessKeyId}/${scope}`)
  url.searchParams.set('X-Amz-Date', amzDate)
  url.searchParams.set('X-Amz-Expires', String(expires))
  url.searchParams.set('X-Amz-SignedHeaders', Object.keys(signed).sort().join(';'))
  const canonicalRequest = [
    input.method.toUpperCase(),
    canonicalUriOf(url),
    canonicalQueryOf(url),
    canonicalHeadersOf(signed),
    Object.keys(signed).sort().join(';'),
    unsignedPayload,
  ].join('\n')
  const signingKey = yield* signingKeyOf({ secretAccessKey: input.secretAccessKey, date, region: input.region, service: input.service })
  url.searchParams.set('X-Amz-Signature', yield* signatureOf({ canonicalRequest, amzDate, scope, signingKey }))
  return { url: url.href, headers: sent, expiresAt: input.now.getTime() + expires * 1000 } satisfies PresignedRequest
})

export interface VerifyPresignedInput {
  readonly method: string
  readonly url: string | URL
  /** The headers the request actually carries, lowercased, including `host` when the platform sends one. */
  readonly headers: Readonly<Record<string, string>>
  readonly region: string
  readonly service: string
  readonly secretAccessKey: string
  readonly now: Date
}

/**
 * Whether a presigned URL authorizes exactly this method, URL and headers, and has not expired. This is what the storage
 * service itself checks, so a server that serves the PUT on the store's behalf accepts the same requests R2 would and
 * nothing else: a changed query, a changed header, a foreign path or a signature past its `X-Amz-Expires` all fail.
 */
export const verifyPresigned = Effect.fn('sigv4 verify presigned')(function* (input: VerifyPresignedInput) {
  const url = input.url instanceof URL ? new URL(input.url) : new URL(input.url)
  const presented = url.searchParams.get('X-Amz-Signature')
  const amzDate = url.searchParams.get('X-Amz-Date')
  const credential = url.searchParams.get('X-Amz-Credential')
  const signedHeaderList = url.searchParams.get('X-Amz-SignedHeaders')
  const expires = Number(url.searchParams.get('X-Amz-Expires'))
  if (presented === null || amzDate === null || credential === null || signedHeaderList === null) return false
  if (url.searchParams.get('X-Amz-Algorithm') !== algorithm) return false
  if (!Number.isInteger(expires) || expires < 1 || expires > maxPresignSeconds) return false
  const scope = credential.split('/').slice(1).join('/')
  if (scope !== `${amzDate.slice(0, 8)}/${input.region}/${input.service}/aws4_request`) return false
  const issuedAt = Date.parse(
    `${amzDate.slice(0, 4)}-${amzDate.slice(4, 6)}-${amzDate.slice(6, 8)}T${amzDate.slice(9, 11)}:${amzDate.slice(11, 13)}:${amzDate.slice(13, 15)}Z`,
  )
  if (Number.isNaN(issuedAt)) return false
  const nowMs = input.now.getTime()
  if (nowMs < issuedAt || nowMs > issuedAt + expires * 1000) return false
  const names = signedHeaderList.split(';').sort()
  if (!names.includes('host')) return false
  const signedHeaders: Array<readonly [string, string]> = []
  for (const name of names) {
    const value = input.headers[name.toLowerCase()] ?? (name === 'host' ? url.host : undefined)
    if (value === undefined) return false
    signedHeaders.push([name, normalizeValue(value)] as const)
  }
  const signed = Object.fromEntries(signedHeaders)
  url.searchParams.delete('X-Amz-Signature')
  const canonicalRequest = [
    input.method.toUpperCase(),
    canonicalUriOf(url),
    canonicalQueryOf(url),
    canonicalHeadersOf(signed),
    names.join(';'),
    unsignedPayload,
  ].join('\n')
  const signingKey = yield* signingKeyOf({ secretAccessKey: input.secretAccessKey, date: amzDate.slice(0, 8), region: input.region, service: input.service })
  return sameString(yield* signatureOf({ canonicalRequest, amzDate, scope, signingKey }), presented)
})

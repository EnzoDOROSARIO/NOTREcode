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

const canonicalQueryOf = (url: URL) =>
  [...url.searchParams.entries()]
    .map(([name, value]) => [encodeSegment(name), encodeSegment(value)] as const)
    .sort(([leftName, leftValue], [rightName, rightValue]) =>
      leftName === rightName ? leftValue.localeCompare(rightValue) : leftName.localeCompare(rightName),
    )
    .map(([name, value]) => `${name}=${value}`)
    .join('&')

const signedOf = (headers: Record<string, string>): SignedRequest => ({ headers })

/** One header value as AWS canonicalizes it: trimmed, inner runs of whitespace collapsed. */
const normalizeValue = (value: string) => value.trim().replace(/\s+/gu, ' ')

export const signRequest = Effect.fn('sigv4 sign request')(function* (input: SignRequestInput) {
  const digest = yield* Digest.Digest
  const mac = yield* Mac.Mac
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
    names.map(name => `${name}:${canonical[name] ?? ''}\n`).join(''),
    signedHeaders,
    input.payloadHash,
  ].join('\n')

  const date = amzDate.slice(0, 8)
  const scope = `${date}/${input.region}/${input.service}/aws4_request`
  const stringToSign = [algorithm, amzDate, scope, yield* digest.digestHex(Digest.sha256, utf8.encode(canonicalRequest))].join('\n')

  const hmac = Effect.fn('sigv4 hmac')(function* (key: Uint8Array, data: string) {
    return yield* mac.sign(yield* Mac.key(Mac.hmacSha256, key), utf8.encode(data))
  })
  const dateKey = yield* hmac(utf8.encode(`AWS4${input.secretAccessKey}`), date)
  const regionKey = yield* hmac(dateKey, input.region)
  const serviceKey = yield* hmac(regionKey, input.service)
  const signingKey = yield* hmac(serviceKey, 'aws4_request')
  const signature = Hex.encode(yield* mac.sign(yield* Mac.key(Mac.hmacSha256, signingKey), utf8.encode(stringToSign)))

  const authorization = `${algorithm} Credential=${input.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`

  return signedOf({ ...canonical, authorization })
})

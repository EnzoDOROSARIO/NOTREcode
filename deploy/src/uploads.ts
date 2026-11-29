import type { R2Bucket } from '@cloudflare/workers-types'
import { Effect, Layer, Option, Schema } from 'effect'
import { Digest, Mac, SecureRandom } from 'effect/crypto'
import { HttpServerRequest, HttpServerResponse } from 'effect/http'
import { presign, verifyPresigned } from '../../plugins/artifacts/src/sigv4.ts'

/**
 * Uploads on a Worker, without a multipart body and without a filesystem: `POST /uploads` answers a short-lived
 * presigned PUT, the client sends the bytes straight to the URL, and `POST /uploads/<participant>/<id>/complete` reads
 * the stored object back (a `HEAD` on the bucket) and records the artifact. Effect's `HttpServerRequest.multipart` is
 * never called: its `toPersisted` would want `FileSystem`, which no Worker has (plans/work/research-2026-11-27, Q2).
 *
 * Where the bytes go is one decision:
 *
 * 1. A deployment that sets `endpoint` (the bucket's S3 origin, `https://<account>.r2.cloudflarestorage.com`) signs URLs
 *    for R2 itself: the body never passes through the Worker. The bucket binding is still what `complete` reads, so the
 *    recorded facts are the object's own.
 * 2. Without it, the Worker serves the same signed URLs itself (`PUT`/`GET /uploads/<participant>/<id>`), which is what
 *    local workerd has and what the system test proves: the signature is verified exactly as R2 would verify it, and the
 *    bytes land in the bound bucket.
 *
 * A key is `<prefix>/<participant>/<id>`: the caller's own participant, an id nobody can guess, so a signature is never
 * issued for another participant's object and `complete` refuses one that does not match. What is stored is capped
 * (`maxBytes`, 20 MiB by default, the web UI's own attachment cap), pinned to one content type by the signature, and the
 * URL expires after at most ten minutes, whatever a deployment asks for.
 */

/** Ten minutes: the longest these routes let a presigned URL live. */
const expiryCeilingSeconds = 600

/** 20 MiB, the cap `apps/web/src/web/views/attachments.ts` applies to an attachment. */
const defaultMaxBytes = 20 * 1024 * 1024

/** The longest accepted media type or name, so a body cannot make a response or a header unbounded. */
const maxTextLength = 200

/** The largest JSON body the two `POST` routes read: a size, a media type and a name. */
const maxRequestBytes = 4096

const idPattern = /^[0-9a-f]{32}$/u

/**
 * The facts `complete` reads off the stored object, before anything records them. A type alias, not an interface: the
 * completion answers it as JSON, and only an object type carries the index signature `Schema.Json` requires.
 */
type CompletedUpload = {
  readonly key: string
  readonly participant: string
  readonly size: number
  readonly mediaType: string
  readonly name: string | null
}

/** What a deployment's artifact catalog answers for a completed upload. */
type RecordedArtifact = {
  readonly id: string
  /** `artifact:<id>`, the URI a message part points at. */
  readonly uri: string
  readonly size: number
  readonly mediaType: string
  readonly name: string | null
}

export interface UploadsOptions {
  /** The bucket the bytes land in: the Worker's `R2Bucket` binding. */
  readonly bucket: R2Bucket
  /** The bucket name a presigned R2 URL names (`<endpoint>/<bucketName>/<key>`). */
  readonly bucketName: string
  /** The S3 credential the signature is made with, from `secret:` references the deployment resolves. */
  readonly accessKeyId: string
  readonly secretAccessKey: string
  /** The bearer token every route requires. Empty refuses every request, so a missing binding fails closed. */
  readonly token: string
  /** The one participant whose keys these routes sign, store and complete. */
  readonly participant: string
  /** The bucket's S3 origin, e.g. `https://<account>.r2.cloudflarestorage.com`. Omitted: the Worker serves the URLs. */
  readonly endpoint?: string | undefined
  /** Key prefix inside the bucket. Default `uploads`; it is one path segment, added under `/uploads/`. */
  readonly prefix?: string | undefined
  /** The most bytes one upload may carry. Default 20 MiB. */
  readonly maxBytes?: number | undefined
  /** How long a signed URL lives, in seconds. Default 300, capped at 600. */
  readonly expiresSeconds?: number | undefined
  /** The clock the URLs are signed with. Default the wall clock; a test passes a fixed one. */
  readonly now?: (() => Date) | undefined
  /**
   * Records the completed upload in the deployment's artifact catalog (a Worker passes an implementation over the
   * kernel's `artifacts` plugin, which turns the object into an `artifact:` URI). Omitted: the completion answers the
   * verified facts and no artifact, so an upload route is useful on its own.
   */
  readonly record?: ((upload: CompletedUpload) => Promise<RecordedArtifact>) | undefined
}

/**
 * The crypto the signing needs, provided once by the entry point: `effect/crypto`'s WebCrypto layers, which work in a
 * Durable Object, a browser and Node alike.
 */
export const uploadsCryptoLayer = Layer.mergeAll(Digest.layerWebCrypto, Mac.layerWebCrypto).pipe(Layer.provideMerge(SecureRandom.layerWebCrypto))

const utf8 = new TextEncoder()

/** Length-checked, accumulate-XOR comparison: a wrong token costs the same as a right one whatever it shares. */
const sameToken = (presented: string, expected: string) => {
  if (expected === '') return false
  const left = utf8.encode(presented)
  const right = utf8.encode(expected)
  if (left.length !== right.length) return false
  let difference = 0
  for (let index = 0; index < left.length; index++) difference |= (left[index] ?? 0) ^ (right[index] ?? 0)
  return difference === 0
}

const bearerOf = (request: HttpServerRequest.HttpServerRequest) => {
  const header = request.headers['authorization'] ?? ''
  return header.startsWith('Bearer ') ? header.slice('Bearer '.length) : ''
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

const noStore = { 'cache-control': 'no-store' } as const

const json = (status: number, body: Schema.Json, headers: Readonly<Record<string, string>> = {}) =>
  HttpServerResponse.jsonUnsafe(body, { status, headers: { ...noStore, ...headers } })

/** One refusal: what went wrong, and the one thing to do next. */
const refused = (status: number, error: string, hint: string, headers: Readonly<Record<string, string>> = {}) => json(status, { error, hint }, headers)

const BeginBody = Schema.Struct({
  size: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  mediaType: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(maxTextLength)),
  name: Schema.optionalKey(Schema.NullOr(Schema.String.check(Schema.isMaxLength(maxTextLength)))),
})

const CompleteBody = Schema.Struct({ name: Schema.optionalKey(Schema.NullOr(Schema.String.check(Schema.isMaxLength(maxTextLength)))) })

const decodeBegin = Schema.decodeUnknownOption(Schema.fromJsonString(BeginBody))
const decodeComplete = Schema.decodeUnknownOption(Schema.fromJsonString(CompleteBody))

/** What a request path names: the collection, one object, or that object's completion. `null` for anything else. */
interface Route {
  readonly kind: 'collection' | 'object' | 'complete'
  readonly participant: string
  readonly id: string
}

const collection: Route = { kind: 'collection', participant: '', id: '' }

/** `/uploads`, `/uploads/<participant>/<id>` and `/uploads/<participant>/<id>/complete`, each segment decoded once. */
const routeOf = (pathname: string): Route | null => {
  const decoded: string[] = []
  for (const segment of pathname.split('/').filter(part => part !== '')) {
    let value: string
    try {
      value = decodeURIComponent(segment)
    } catch {
      return null
    }
    if (value === '' || value === '.' || value === '..' || value.includes('\\')) return null
    decoded.push(value)
  }
  const [head, participant, id, complete, ...rest] = decoded
  if (head !== 'uploads' || rest.length > 0) return null
  if (participant === undefined) return collection
  if (id === undefined) return null
  if (complete === undefined) return { kind: 'object', participant, id }
  return complete === 'complete' ? { kind: 'complete', participant, id } : null
}

const randomId = () => crypto.randomUUID().replace(/-/gu, '')

/**
 * The routes' whole behaviour, as one function of its options: mount it with `HttpRouter.add` before the transport's
 * catch-all, or call it from a test.
 */
export const makeUploadsHandler = (options: UploadsOptions) => {
  const prefix = (options.prefix ?? 'uploads').replace(/^\/+|\/+$/gu, '')
  const maxBytes = options.maxBytes ?? defaultMaxBytes
  const expiresSeconds = Math.min(Math.max(Math.round(options.expiresSeconds ?? 300), 1), expiryCeilingSeconds)
  const endpoint = options.endpoint?.replace(/\/+$/u, '')
  const now = options.now ?? (() => new Date())

  /** The object key a participant's upload occupies: the bucket layout, with no way out of the prefix. */
  const keyOf = (participant: string, id: string) => (prefix === '' ? `${participant}/${id}` : `${prefix}/${participant}/${id}`)

  const absoluteOf = (request: HttpServerRequest.HttpServerRequest) =>
    request.url.startsWith('http') ? new URL(request.url) : new URL(request.url, `http://${request.headers['host'] ?? 'localhost'}`)

  /** Where a client sends its bytes for this object: the bucket's own S3 path, or this Worker's route for it. */
  const targetOf = (request: HttpServerRequest.HttpServerRequest, participant: string, id: string) =>
    endpoint === undefined ? `${absoluteOf(request).origin}/uploads/${participant}/${id}` : `${endpoint}/${options.bucketName}/${keyOf(participant, id)}`

  const signed = (method: 'GET' | 'PUT', target: string, headers?: Readonly<Record<string, string>>) =>
    presign({
      method,
      url: target,
      headers,
      region: 'auto',
      service: 's3',
      accessKeyId: options.accessKeyId,
      secretAccessKey: options.secretAccessKey,
      now: now(),
      expiresSeconds,
    })

  const verified = (request: HttpServerRequest.HttpServerRequest) =>
    verifyPresigned({
      method: request.method,
      url: absoluteOf(request),
      headers: request.headers,
      region: 'auto',
      service: 's3',
      secretAccessKey: options.secretAccessKey,
      now: now(),
    })

  /** The JSON body of a `POST`, decoded, or `null` when it is missing, oversized or not that shape. */
  const bodyOf = <A>(request: HttpServerRequest.HttpServerRequest, decode: (text: string) => Option.Option<A>) =>
    Effect.gen(function* () {
      const text = yield* request.text.pipe(Effect.orElseSucceed(() => ''))
      if (utf8.encode(text).byteLength > maxRequestBytes) return null
      return Option.getOrNull(decode(text))
    })

  const begin = (request: HttpServerRequest.HttpServerRequest) =>
    Effect.gen(function* () {
      const declared = yield* bodyOf(request, decodeBegin)
      if (declared === null)
        return refused(
          400,
          'starting an upload needs { "size": <bytes>, "mediaType": "<type>" }',
          'Send the JSON body describe the file you are about to PUT: its byte length and its content type.',
        )
      if (declared.size > maxBytes)
        return refused(
          413,
          `${declared.size} bytes is over this deployment's ${maxBytes}-byte cap`,
          `Send a smaller file (at most ${maxBytes} bytes), or keep it outside maocode and attach a link to it.`,
        )
      const id = randomId()
      const contentType = declared.mediaType
      const url = yield* signed('PUT', targetOf(request, options.participant, id), { 'content-type': contentType })
      return json(200, {
        key: keyOf(options.participant, id),
        url: url.url,
        method: 'PUT',
        headers: { 'content-type': contentType },
        expiresAt: url.expiresAt,
      })
    })

  const store = (request: HttpServerRequest.HttpServerRequest, route: Route) =>
    Effect.gen(function* () {
      if (route.participant !== options.participant) return foreignKey()
      if (!(yield* verified(request)))
        return refused(
          403,
          'this URL is not signed for this request',
          'PUT the body to the URL POST /uploads answered, unchanged, and send the content type it names in `headers`.',
        )
      // The declared length refuses an over-size body before it is buffered; the buffered length is then the real check.
      const declaredLength = Number(request.headers['content-length'] ?? Number.NaN)
      if (Number.isFinite(declaredLength) && declaredLength > maxBytes) return tooLarge(declaredLength)
      const bytes = new Uint8Array(yield* request.arrayBuffer.pipe(Effect.orElseSucceed(() => new ArrayBuffer(0))))
      if (bytes.byteLength > maxBytes) return tooLarge(bytes.byteLength)
      if (bytes.byteLength === 0) return refused(400, 'the upload body arrived empty', 'Send the file as the PUT body; an empty body stores nothing.')
      const key = keyOf(route.participant, route.id)
      const stored = yield* Effect.tryPromise({
        try: () => options.bucket.put(key, bytes, { httpMetadata: { contentType: request.headers['content-type'] ?? 'application/octet-stream' } }),
        catch: error => messageOf(error),
      }).pipe(Effect.option)
      if (Option.isNone(stored))
        return refused(502, 'the bucket refused the bytes', 'Retry the PUT; if it keeps failing, check the bucket binding and its lifecycle rules.')
      return json(200, { key, size: bytes.byteLength })
    })

  const read = (request: HttpServerRequest.HttpServerRequest, route: Route) =>
    Effect.gen(function* () {
      if (route.participant !== options.participant) return foreignKey()
      if (!(yield* verified(request))) return refused(403, 'this URL is not signed for this request', 'Use the read URL the completion answered, unchanged.')
      const key = keyOf(route.participant, route.id)
      const object = yield* Effect.tryPromise({ try: () => options.bucket.get(key), catch: error => messageOf(error) }).pipe(Effect.option)
      if (Option.isNone(object)) return refused(502, 'the bucket could not be read', 'Retry the read; if it keeps failing, check the bucket binding.')
      const body = object.value
      if (body === null) return refused(404, `no bytes at this upload yet`, 'PUT the file to the URL POST /uploads answered, then complete it.')
      const bytes = new Uint8Array(yield* Effect.promise(() => body.arrayBuffer()))
      return HttpServerResponse.uint8Array(bytes, {
        headers: { 'content-type': body.httpMetadata?.contentType ?? 'application/octet-stream', 'cache-control': 'private, max-age=300' },
      })
    })

  const complete = (request: HttpServerRequest.HttpServerRequest, route: Route) =>
    Effect.gen(function* () {
      if (route.participant !== options.participant) return foreignKey()
      const key = keyOf(route.participant, route.id)
      const object = yield* Effect.tryPromise({ try: () => options.bucket.head(key), catch: error => messageOf(error) }).pipe(Effect.option)
      if (Option.isNone(object)) return refused(502, 'the bucket could not be read', 'Retry the completion; if it keeps failing, check the bucket binding.')
      const head = object.value
      if (head === null)
        return refused(
          404,
          'no bytes at this upload yet',
          'PUT the file to the URL POST /uploads answered first: completing records what the bucket already holds.',
        )
      if (head.size > maxBytes) {
        yield* Effect.tryPromise({ try: () => options.bucket.delete(key), catch: error => messageOf(error) }).pipe(Effect.ignore)
        return refused(
          413,
          `the stored object is ${head.size} bytes, over this deployment's ${maxBytes}-byte cap`,
          'It was deleted: start again with POST /uploads and a body within the cap.',
        )
      }
      const declared = yield* bodyOf(request, decodeComplete)
      const upload: CompletedUpload = {
        key,
        participant: route.participant,
        size: head.size,
        mediaType: head.httpMetadata?.contentType ?? 'application/octet-stream',
        name: declared?.name ?? null,
      }
      const record = options.record
      let artifact: RecordedArtifact | null = null
      if (record !== undefined) {
        const recorded = yield* Effect.tryPromise({ try: () => record(upload), catch: error => messageOf(error) }).pipe(Effect.option)
        if (Option.isNone(recorded))
          return refused(
            502,
            'the artifact could not be recorded',
            "The bytes are in the bucket: retry the completion, and check the deployment's artifact catalog if it keeps failing.",
          )
        artifact = recorded.value
      }
      const url = yield* signed('GET', targetOf(request, route.participant, route.id))
      return json(200, { upload, artifact, read: { url: url.url, expiresAt: url.expiresAt } })
    })

  const foreignKey = () =>
    refused(
      403,
      'a key belongs to the participant it names',
      "Start the upload with POST /uploads and use the key it answers: these routes never sign, store or complete another participant's key.",
    )

  const missing = () => refused(404, 'no such upload', 'POST /uploads starts one: the id it answers is the only key these routes store or complete.')

  const tooLarge = (size: number) =>
    refused(
      413,
      `${size} bytes is over this deployment's ${maxBytes}-byte cap`,
      `Send a smaller file (at most ${maxBytes} bytes), or keep it outside maocode and attach a link to it.`,
    )

  return (request: HttpServerRequest.HttpServerRequest) =>
    Effect.gen(function* () {
      const route = routeOf(new URL(request.url, 'http://localhost').pathname)
      if (route === null)
        return refused(
          404,
          'no such upload route',
          'POST /uploads starts one; the URL it answers holds the bytes; POST /uploads/<participant>/<id>/complete records them.',
        )
      // The two routes that decide what may be stored ask for the deployment's token. The object routes do not: their
      // credential is the presigned signature itself, which is why a browser or a CLI can PUT without the token.
      if (route.kind !== 'object' && !sameToken(bearerOf(request), options.token))
        return refused(401, "an upload needs the deployment's bearer token", 'Send `Authorization: Bearer <the token the deployment binds>`.')
      if (route.kind === 'collection' && request.method === 'POST') return yield* begin(request)
      if (route.kind === 'complete' && request.method === 'POST') return idPattern.test(route.id) ? yield* complete(request, route) : missing()
      if (route.kind === 'object') {
        if (!idPattern.test(route.id)) return missing()
        if (request.method === 'PUT') return yield* store(request, route)
        if (request.method === 'GET') return yield* read(request, route)
      }
      return refused(
        405,
        `${request.method} is not how an upload works`,
        'POST /uploads to start, PUT the URL it answers, GET it to read back, POST .../complete to record.',
        {
          allow: route.kind === 'collection' || route.kind === 'complete' ? 'POST' : 'GET, PUT',
        },
      )
    })
}

import { Effect, Schema } from 'effect'
import * as Digest from 'effect/crypto/Digest'
import { type HttpServerRequest, HttpServerResponse } from 'effect/http'

/**
 * How a file of the built page is answered: compressed once, sent as it is to a browser that accepts it, and cached as its
 * name allows. The server's page route (`@notrecode/web-app`) and the page server of the tests and measurements
 * (`apps/web/src/server/built-page.ts`) both answer through it, so a load measured on the second transfers what a real one does.
 */

/** How a file is held: brotli when the build compressed it (it has the time), gzip when this process did. */
type FileCoding = 'br' | 'gzip'

/** One built file as it is kept between requests. */
export interface CompressedFile {
  /** The file's bytes, compressed with `coding`. */
  readonly bytes: Uint8Array
  readonly coding: FileCoding
  /**
   * The same file in gzip, made on the first ask and kept: a browser offers brotli only over HTTPS and on localhost, so a
   * phone on the plain HTTP address takes this one.
   */
  readonly gzip: Effect.Effect<Uint8Array, BuiltFileFailure>
  /** A weak validator over those bytes: a file whose name carries no hash revalidates to a 304 instead of downloading again. */
  readonly etag: string
}

/** A built file that cannot be served as itself: the build produced it wrong, so rebuilding is the recovery. */
export class BuiltFileFailure extends Schema.TaggedError<BuiltFileFailure>()('BuiltFileFailure', {
  message: Schema.String,
  hint: Schema.String,
}) {}

/** The one failure of a broken build, named where it happens so both directions of the compression share its hint. */
const corrupt = (message: string) =>
  new BuiltFileFailure({ message, hint: 'Rebuild the UI with node apps/web/src/build.ts (a binary: node apps/cli/build.ts), then restart.' })

/** A stream that rejects instead of throwing: a corrupt asset is the build's failure, never a defect of the server. */
const gzip = (path: string, bytes: Uint8Array): Effect.Effect<Uint8Array, BuiltFileFailure> =>
  Effect.tryPromise({
    try: () => new Response(new Blob([new Uint8Array(bytes)]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer(),
    catch: cause => corrupt(`the built file ${path} could not be compressed: ${String(cause)}`),
  }).pipe(Effect.map(buffer => new Uint8Array(buffer)))

/** The file itself, out of either coding. */
const decoded = (path: string, held: Pick<CompressedFile, 'bytes' | 'coding'>): Effect.Effect<Uint8Array, BuiltFileFailure> => {
  const format = held.coding === 'br' ? 'brotli' : 'gzip'

  return Effect.tryPromise({
    try: () => new Response(new Blob([new Uint8Array(held.bytes)]).stream().pipeThrough(new DecompressionStream(format))).arrayBuffer(),
    catch: cause => corrupt(`the built file ${path} is not ${format}: ${String(cause)}`),
  }).pipe(Effect.map(buffer => new Uint8Array(buffer)))
}

const held = Effect.fn('asset hash')(function* (path: string, bytes: Uint8Array, coding: FileCoding) {
  const digest = yield* Digest.Digest
  const hex = yield* digest.digestHex(Digest.sha256, bytes).pipe(Effect.orDie)
  const gzipped =
    coding === 'gzip' ? Effect.succeed(bytes) : yield* Effect.cached(decoded(path, { bytes, coding }).pipe(Effect.flatMap(file => gzip(path, file))))

  return { bytes, coding, gzip: gzipped, etag: `W/"${hex.slice(0, 24)}"` } satisfies CompressedFile
}, Effect.provide(Digest.layerWebCrypto))

const contentTypes = new Map<string, string>([
  ['html', 'text/html; charset=utf-8'],
  ['js', 'text/javascript; charset=utf-8'],
  ['mjs', 'text/javascript; charset=utf-8'],
  ['css', 'text/css; charset=utf-8'],
  ['json', 'application/json'],
  ['map', 'application/json'],
  ['webmanifest', 'application/manifest+json'],
  ['txt', 'text/plain; charset=utf-8'],
  ['png', 'image/png'],
  ['jpg', 'image/jpeg'],
  ['jpeg', 'image/jpeg'],
  ['gif', 'image/gif'],
  ['webp', 'image/webp'],
  ['svg', 'image/svg+xml'],
  ['ico', 'image/x-icon'],
  ['woff', 'font/woff'],
  ['woff2', 'font/woff2'],
  ['ttf', 'font/ttf'],
  ['wasm', 'application/wasm'],
])

const lastSegment = (path: string): string => path.slice(path.lastIndexOf('/') + 1)

const contentTypeOf = (path: string): string =>
  contentTypes.get(
    lastSegment(path)
      .slice(lastSegment(path).lastIndexOf('.') + 1)
      .toLowerCase(),
  ) ?? 'application/octet-stream'

/** The codings of `Accept-Encoding` (`gzip, br;q=0.8`), without the ones it refuses with `q=0`. */
const accepts = (request: HttpServerRequest.HttpServerRequest, coding: FileCoding): boolean =>
  (request.headers['accept-encoding'] ?? '').split(',').some(offer => {
    const [name = '', ...parameters] = offer.split(';').map(part => part.trim().toLowerCase())
    return name === coding && !parameters.some(parameter => /^q=0(?:\.0*)?$/u.test(parameter))
  })

interface Answer {
  readonly status: number
  readonly body: Uint8Array
  readonly contentType: string
  readonly headers: Readonly<Record<string, string>>
}

/** A `HEAD` answers the headers of the `GET` with no body, so a cache or a probe sees the same metadata. */
const respond = (request: HttpServerRequest.HttpServerRequest, answer: Answer): HttpServerResponse.HttpServerResponse =>
  request.method === 'HEAD'
    ? HttpServerResponse.empty({
        status: answer.status,
        headers: { ...answer.headers, 'content-type': answer.contentType, 'content-length': String(answer.body.byteLength) },
      })
    : HttpServerResponse.uint8Array(answer.body, {
        status: answer.status,
        headers: { ...answer.headers, 'content-type': answer.contentType },
      })

/** `If-None-Match` lists one or more validators (RFC 9110 §13.1.2): any of them naming this file's is a match. */
const matchesEtag = (request: HttpServerRequest.HttpServerRequest, etag: string): boolean =>
  (request.headers['if-none-match'] ?? '').split(',').some(tag => tag.trim() === etag)

const answer = Effect.fn('asset serve')(function* (
  request: HttpServerRequest.HttpServerRequest,
  path: string,
  asset: CompressedFile,
  securityHeaders: Readonly<Record<string, string>>,
) {
  // Everything under /assets/ is content-addressed by Vite (a hash in the name): it can be cached forever. The rest (the
  // view tables, the manifest, the worker, the icons) keeps its name across builds, so the browser revalidates it and an
  // unchanged file costs a 304 instead of its bytes.
  const cacheControl = path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache'
  // One weak validator for every coding: brotli, gzip and the decoded bytes are the same file.
  const cachedHeaders = { ...securityHeaders, 'cache-control': cacheControl, etag: asset.etag, vary: 'accept-encoding' }
  if (matchesEtag(request, asset.etag)) return HttpServerResponse.empty({ status: 304, headers: cachedHeaders })
  const send = (body: Uint8Array, coding?: FileCoding) =>
    respond(request, {
      status: 200,
      body,
      contentType: contentTypeOf(path),
      headers: coding === undefined ? cachedHeaders : { ...cachedHeaders, 'content-encoding': coding },
    })
  if (accepts(request, asset.coding)) return send(asset.bytes, asset.coding)
  if (accepts(request, 'gzip')) return send(yield* asset.gzip, 'gzip')

  return send(yield* decoded(path, asset))
})

export class BuiltFile {
  /** The failure of a file the build wrote wrong. */
  static readonly corrupt = corrupt
  /** Bytes that are compressed already, with their validator. */
  static readonly held = held
  static readonly decoded = decoded
  static readonly gzip = gzip
  /** Whether the browser takes this coding. */
  static readonly accepts = accepts
  /** An answer with a body, which a `HEAD` gets without it. */
  static readonly respond = respond
  /** The file at `path`, with the security headers of the page it belongs to. */
  static readonly answer = answer

  static compressed(path: string, bytes: Uint8Array): Effect.Effect<CompressedFile, BuiltFileFailure> {
    return Effect.flatMap(gzip(path, bytes), gzipped => held(path, gzipped, 'gzip'))
  }
}

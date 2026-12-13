import { artifactsOpen } from '@notrecode/artifacts/contracts'
import { CurrentInvocation } from '@notrecode/kernel/invocation'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { Effect } from 'effect'
import { HttpServerRequest, HttpServerResponse } from 'effect/http'
import type { MountedRoute } from './server.ts'

/** The token is the credential: whoever holds a fresh read handle may read that one artifact, nothing else. */
const handleInvocation = { participant: { id: 'artifact-handle', kind: 'service' as const }, scope: {}, correlationId: 'artifact-handle' }

/** The refusal each failure the route knows answers with, by error tag; any other tag is an internal error. */
interface Refusals {
  readonly [tag: string]: { readonly status: number; readonly error: string }
}

const refusals: Refusals = {
  ArtifactHandleInvalid: { status: 403, error: 'the read handle expired or is for another artifact; call artifacts.get for a fresh one' },
  ArtifactNotFound: { status: 404, error: 'no such artifact; it was removed or pruned (artifacts.list shows what is stored)' },
  ResolutionError: { status: 404, error: 'the artifacts plugin is not loaded; enable plugins.builtin.artifacts' },
}

/** Types a browser may render inline; anything else downloads, so a stored HTML or SVG file never runs on this origin. */
const inlineTypes: ReadonlySet<string> = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'application/pdf', 'text/plain'])

/** ISO base media file format brands whose payload is a still image or an image sequence: the same `ftyp` box, no movie. */
const imageBrands: ReadonlySet<string> = new Set(['avif', 'avis', 'heic', 'heix', 'heim', 'heis', 'hevc', 'hevx', 'mif1', 'msf1'])

/** `ftyp` at byte 4, after the box size, and a major brand at byte 8 that does not name an image. */
const isMp4 = (bytes: Uint8Array) =>
  bytes.length >= 12 &&
  [0x66, 0x74, 0x79, 0x70].every((byte, index) => bytes[4 + index] === byte) &&
  !imageBrands.has(
    Array.from(bytes.subarray(8, 12), byte => String.fromCharCode(byte))
      .join('')
      .toLowerCase(),
  )

const ebmlMagic: ReadonlyArray<number> = [0x1a, 0x45, 0xdf, 0xa3]
/** The `DocType` element id, a four-byte value size, then `webm`: Matroska carries the same magic under another name. */
const webmDocType: ReadonlyArray<number> = [0x42, 0x82, 0x84, 0x77, 0x65, 0x62, 0x6d]

const isWebm = (bytes: Uint8Array) => {
  if (!ebmlMagic.every((byte, index) => bytes[index] === byte)) return false
  const window = Math.min(bytes.length, 64)
  for (let start = ebmlMagic.length; start + webmDocType.length <= window; start++)
    if (webmDocType.every((byte, index) => bytes[start + index] === byte)) return true
  return false
}

/**
 * The video type the bytes themselves prove, never the type the row declares: an artifact stored before video was sniffed
 * can carry a self-declared `video/mp4`. These are `plugins/artifacts/src/sniff.ts`'s signatures, repeated here because
 * loading that package's module graph at server boot would charge every boot for a plugin that may be off (golden rule 10).
 */
const videoTypeOf = (bytes: Uint8Array): 'video/mp4' | 'video/webm' | undefined => (isMp4(bytes) ? 'video/mp4' : isWebm(bytes) ? 'video/webm' : undefined)

/** A single `bytes=N-M`, `N-` or `-N`, clamped to the body; anything malformed or unsatisfiable is refused, never guessed. */
const parseRange = (header: string | undefined, size: number): { readonly start: number; readonly end: number } | 'unsatisfiable' | undefined => {
  if (header === undefined) return undefined
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (match === null) return 'unsatisfiable'
  const [, from = '', to = ''] = match
  if (from === '' && to === '') return 'unsatisfiable'
  const count = (digits: string) => {
    const value = Number(digits)
    return Number.isSafeInteger(value) ? value : undefined
  }
  if (from === '') {
    const suffix = count(to)
    if (suffix === undefined || suffix === 0 || size === 0) return 'unsatisfiable'
    return { start: Math.max(0, size - suffix), end: size - 1 }
  }
  const start = count(from)
  const end = to === '' ? size - 1 : count(to)
  if (start === undefined || end === undefined || start >= size || end < start) return 'unsatisfiable'
  return { start, end: Math.min(end, size - 1) }
}

/**
 * `GET /artifacts/<id>?token=<token>`: the bytes a read handle from `artifacts.get` grants (an `<img src>` in the web
 * app, a link an agent hands over). Served beside the transport while the artifacts plugin is loaded; 404 otherwise.
 * A verified video answers `Range` with a 206 slice, so a browser can seek without downloading the whole file.
 */
export const artifactsRoute = (options: { readonly kernel: KernelShape }): MountedRoute => ({
  prefix: '/artifacts/',
  app: Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    if (request.method !== 'GET') return HttpServerResponse.jsonUnsafe({ error: 'GET only' }, { status: 405 })
    const [pathname = '', query = ''] = request.url.split('?')
    const id = decodeURIComponent(pathname.slice('/artifacts/'.length))
    const token = new URLSearchParams(query).get('token') ?? ''
    if (id === '' || token === '') return HttpServerResponse.jsonUnsafe({ error: 'GET /artifacts/<id>?token=<token> from artifacts.get' }, { status: 400 })
    return yield* options.kernel.invoke(artifactsOpen, { id, token }).pipe(
      Effect.map(opened => {
        const video = videoTypeOf(opened.bytes)
        const inline = video !== undefined || inlineTypes.has(opened.artifact.mediaType)
        const headers = {
          // Content-addressed: the bytes behind an id never change.
          'cache-control': 'private, max-age=86400, immutable',
          'x-content-type-options': 'nosniff',
          'content-security-policy': "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'",
          'content-disposition': `${inline ? 'inline' : 'attachment'}; filename="${(opened.artifact.name ?? 'artifact').replace(/["\\\r\n]/g, '_')}"`,
        }
        if (video === undefined)
          return HttpServerResponse.uint8Array(opened.bytes, { contentType: inline ? opened.artifact.mediaType : 'application/octet-stream', headers })
        // Only bytes the sniff proved are video can be seeked in; anything else ignores `Range` and sends the whole body.
        const seekable = { ...headers, 'accept-ranges': 'bytes' }
        const size = opened.bytes.length
        const range = parseRange(request.headers['range'], size)
        if (range === 'unsatisfiable') return HttpServerResponse.empty({ status: 416, headers: { ...seekable, 'content-range': `bytes */${size}` } })
        if (range === undefined) return HttpServerResponse.uint8Array(opened.bytes, { contentType: video, headers: seekable })
        return HttpServerResponse.uint8Array(opened.bytes.subarray(range.start, range.end + 1), {
          status: 206,
          contentType: video,
          headers: { ...seekable, 'content-range': `bytes ${range.start}-${range.end}/${size}` },
        })
      }),
      Effect.catch(error => {
        const known = refusals[error._tag]
        const refusal = known ?? { status: 500, error: `could not read the artifact (${error._tag}); retry, or check the server log` }
        return Effect.succeed(HttpServerResponse.jsonUnsafe({ error: refusal.error }, { status: refusal.status }))
      }),
      Effect.provideService(CurrentInvocation, handleInvocation),
      Effect.withSpan('artifact serve'),
    )
  }),
})

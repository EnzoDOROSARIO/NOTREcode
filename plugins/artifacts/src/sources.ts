import { Duration, Effect, FileSystem, Path, Result, Stream } from 'effect'
import { Base64 } from 'effect/encoding'
import type { HttpClient } from 'effect/http'
import { ArtifactRejected } from './contracts.ts'

/** The bytes of one source plus what it says about itself. */
export interface Loaded {
  readonly bytes: Uint8Array
  readonly name: string | undefined
  readonly declared: string | undefined
}

export interface SourceInput {
  readonly path?: string | undefined
  readonly url?: string | undefined
  readonly base64?: string | undefined
  readonly text?: string | undefined
  readonly name?: string | undefined
  readonly mediaType?: string | undefined
}

const reject = (reason: ArtifactRejected['reason'], message: string, hint: string) => new ArtifactRejected({ reason, message, hint })

const tooLarge = (size: number | string, max: number) =>
  reject('too-large', `the file is ${size} bytes, over the ${max}-byte limit`, `Attach a smaller file, or raise plugins.builtin.artifacts.config.maxBytes.`)

/** `localhost`, loopback, link-local, private and unique-local ranges: a fetched URL may not point there unless allowed. */
const isPrivateHost = (host: string) => {
  const bare = host.replace(/^\[|\]$/g, '').toLowerCase()
  if (bare === 'localhost' || bare.endsWith('.localhost') || bare === '::1' || bare === '::' || bare === '0.0.0.0') return true
  if (/^(fc|fd)[0-9a-f]{2}:/.test(bare) || bare.startsWith('fe80:')) return true
  const octets = bare.split('.').map(Number)
  if (octets.length !== 4 || octets.some(octet => !Number.isInteger(octet))) return false
  const [a = 0, b = 0] = octets
  return (
    a === 10 ||
    a === 127 ||
    a === 0 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127)
  )
}

const nameFromUrl = (url: URL) => {
  const last = url.pathname.split('/').filter(Boolean).at(-1)
  return last === undefined ? undefined : decodeURIComponent(last)
}

/** `data:<type>;base64,<data>` or bare base64. */
const fromBase64 = (value: string, max: number) => {
  const match = /^data:([^;,]+)?(?:;[^,]*)?;base64,(.*)$/s.exec(value)
  const data = (match?.[2] ?? value).replace(/\s+/g, '')
  // Base64 is 4 characters per 3 bytes: refuse before decoding something far over the limit.
  if (Math.floor((data.length * 3) / 4) > max + 3) return Effect.fail(tooLarge(`about ${Math.floor((data.length * 3) / 4)}`, max))
  const decoded = Base64.decode(data)
  if (Result.isFailure(decoded)) return Effect.fail(reject('invalid-source', 'base64 is not valid', 'Send standard base64 (or a data: URL) of the file bytes.'))
  return Effect.succeed({ bytes: decoded.success, declared: match?.[1] })
}

/**
 * Reads exactly one source. Paths resolve against `baseDir` (the project) and are read on this machine. URLs must be
 * http(s), are fetched with a timeout and read as a bounded stream, so a huge or endless body stops at `maxBytes`.
 */
export const loadSource = (options: {
  readonly input: SourceInput
  readonly maxBytes: number
  readonly baseDir: string | undefined
  readonly http: HttpClient.HttpClient
  readonly allowPrivateUrls: boolean
  readonly fetchTimeoutSeconds: number
}): Effect.Effect<Loaded, ArtifactRejected, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const input = options.input
    const given = [input.path, input.url, input.base64, input.text].filter(value => value !== undefined)
    if (given.length !== 1)
      return yield* reject(
        'invalid-source',
        given.length === 0 ? 'no source was given' : `${given.length} sources were given`,
        'Pass exactly one of path, url, base64 or text.',
      )
    if (input.text !== undefined) {
      const bytes = new TextEncoder().encode(input.text)
      if (bytes.length > options.maxBytes) return yield* tooLarge(bytes.length, options.maxBytes)
      return { bytes, name: input.name, declared: input.mediaType }
    }
    if (input.base64 !== undefined) {
      const decoded = yield* fromBase64(input.base64, options.maxBytes)
      if (decoded.bytes.length > options.maxBytes) return yield* tooLarge(decoded.bytes.length, options.maxBytes)
      return { bytes: decoded.bytes, name: input.name, declared: input.mediaType ?? decoded.declared }
    }
    if (input.path !== undefined) {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const file = options.baseDir === undefined ? path.resolve(input.path) : path.resolve(options.baseDir, input.path)
      const unreadable = (detail: string) => reject('unreadable', `${file} could not be read: ${detail}`, 'Check the path exists and is a readable file.')
      const info = yield* fs.stat(file).pipe(Effect.mapError(error => unreadable(error.message)))
      if (info.type !== 'File') return yield* unreadable(`it is a ${info.type.toLowerCase()}, not a file`)
      if (Number(info.size) > options.maxBytes) return yield* tooLarge(Number(info.size), options.maxBytes)
      const bytes = yield* fs.readFile(file).pipe(Effect.mapError(error => unreadable(error.message)))
      return { bytes, name: input.name ?? path.basename(file), declared: input.mediaType }
    }
    const raw = input.url ?? ''
    const url = URL.canParse(raw) ? new URL(raw) : undefined
    if (url === undefined || (url.protocol !== 'http:' && url.protocol !== 'https:'))
      return yield* reject('invalid-source', `${raw} is not an http(s) URL`, 'Pass an absolute http:// or https:// URL, or attach the file by path.')
    if (!options.allowPrivateUrls && isPrivateHost(url.hostname))
      return yield* reject(
        'blocked-url',
        `${url.hostname} is a local or private address`,
        'Download the file yourself and attach it by path, or set plugins.builtin.artifacts.config.allowPrivateUrls to true.',
      )
    return yield* fetchUrl({
      url,
      maxBytes: options.maxBytes,
      http: options.http,
      fetchTimeoutSeconds: options.fetchTimeoutSeconds,
      name: input.name,
      mediaType: input.mediaType,
    })
  })

/** One bounded download: `content-length` first, then a stream that fails past `maxBytes`, under one deadline. */
const fetchUrl = (options: {
  readonly url: URL
  readonly maxBytes: number
  readonly http: HttpClient.HttpClient
  readonly fetchTimeoutSeconds: number
  readonly name: string | undefined
  readonly mediaType: string | undefined
}): Effect.Effect<Loaded, ArtifactRejected> =>
  Effect.gen(function* () {
    const url = options.url
    const failed = (detail: string) => reject('fetch-failed', `${url.href} could not be downloaded: ${detail}`, 'Check the URL opens in a browser, then retry.')
    const response = yield* options.http.get(url).pipe(Effect.mapError(error => failed(error.message)))
    if (response.status < 200 || response.status >= 300) return yield* failed(`HTTP ${response.status}`)
    const announced = Number(response.headers['content-length'] ?? Number.NaN)
    if (Number.isFinite(announced) && announced > options.maxBytes) return yield* tooLarge(announced, options.maxBytes)
    const chunks = yield* response.stream.pipe(
      Stream.mapError(error => failed(error.message)),
      Stream.runFoldEffect(
        () => ({ size: 0, parts: new Array<Uint8Array>() }),
        (acc, chunk) => {
          const size = acc.size + chunk.length
          if (size > options.maxBytes) return Effect.fail(tooLarge(`more than ${options.maxBytes}`, options.maxBytes))
          acc.parts.push(chunk)
          return Effect.succeed({ size, parts: acc.parts })
        },
      ),
    )
    const bytes = new Uint8Array(chunks.size)
    let offset = 0
    for (const part of chunks.parts) {
      bytes.set(part, offset)
      offset += part.length
    }
    const contentType = response.headers['content-type']?.split(';')[0]?.trim()
    return { bytes, name: options.name ?? nameFromUrl(url), declared: options.mediaType ?? contentType }
  }).pipe(
    Effect.scoped,
    Effect.timeoutOrElse({
      duration: Duration.seconds(options.fetchTimeoutSeconds),
      orElse: () =>
        Effect.fail(reject('fetch-failed', `${options.url.href} gave no complete answer within ${options.fetchTimeoutSeconds} s`, 'Retry, or download the file and attach it by path.')),
    }),
    Effect.withSpan('artifact fetch', { attributes: { host: options.url.host } }),
  )

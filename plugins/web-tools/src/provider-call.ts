import { Clock, Duration, Effect, Schema } from 'effect'
import { HttpClient, type HttpClientRequest, type HttpClientResponse } from 'effect/http'
import { WebSearchFailed } from './contracts.ts'
import type { SearchHit } from './contracts.ts'

/** Sent by the free indexes and by DuckDuckGo: no mail address, no project name. */
export const websearchUserAgent = 'websearch-client/1.0'

const timeout = Duration.seconds(20)
const maxSnippet = 600
const minute = 60_000
const hour = 60 * minute
const maxPauseMillis = 7 * 24 * 60 * 60 * 1_000

const sourceOf = (bytes: Uint8Array) => new Blob([new Uint8Array(bytes)]).stream()

const decodeBody = (provider: string, bytes: Uint8Array) => {
  const gzipped = bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b
  if (!gzipped) return Effect.succeed(new TextDecoder().decode(bytes))
  return Effect.tryPromise({
    try: () => new Response(sourceOf(bytes).pipeThrough(new DecompressionStream('gzip'))).arrayBuffer(),
    // What the cause says is the whole message: a body that will not unzip is a provider that changed its answer.
    catch: cause =>
      ProviderResults.failed(
        provider,
        // A body that will not unzip carries no message of its own: its name is all a report can quote.
        `${provider} returned an unexpected response: ${cause instanceof Error ? cause.message || cause.name : String(cause)}`,
        'The provider changed its API; report it, and list another provider first meanwhile.',
      ),
  }).pipe(Effect.map(buffer => new TextDecoder().decode(new Uint8Array(buffer))))
}

const namedEntities = new Map([
  ['amp', '&'],
  ['lt', '<'],
  ['gt', '>'],
  ['quot', '"'],
  ['apos', "'"],
  ['nbsp', ' '],
])

const codePoint = (value: number, fallback: string) => (Number.isInteger(value) && value >= 0 && value <= 0x10ffff ? String.fromCodePoint(value) : fallback)

const entity = (match: string, code: string) => {
  if (code.startsWith('#x') || code.startsWith('#X')) return codePoint(Number.parseInt(code.slice(2), 16), match)
  if (code.startsWith('#')) return codePoint(Number.parseInt(code.slice(1), 10), match)
  return namedEntities.get(code) ?? match
}

/** Providers return highlighter markup (`<strong>`) and entities in snippets; hits carry plain text. */
const plain = (text: string) =>
  text
    .replace(/<[^>]*>/gu, '')
    .replace(/&(#x[\da-f]+|#\d+|[a-z]+);/giu, entity)
    .replace(/\s+/gu, ' ')
    .trim()
    .slice(0, maxSnippet)

/**
 * What a provider's answer becomes: one hit per result, the ones a person sees, and the failure its own status or body
 * means. Pure, so every index and every keyed provider builds its answer the same way.
 */
export class ProviderResults {
  /** Epoch ms from a header value: rounded up to a whole ms and capped at 7 days from now. */
  static readonly boundedAt = (value: number, now: number) =>
    Number.isFinite(value) ? Math.min(Math.max(Math.ceil(value), now), now + maxPauseMillis) : now + maxPauseMillis

  static readonly hit = (fields: {
    readonly title?: string | null | undefined
    readonly url: string
    readonly snippet?: string | null | undefined
    readonly publishedAt?: string | null | undefined
  }): SearchHit => ({
    title: plain(fields.title ?? '') || fields.url,
    url: fields.url,
    snippet: plain(fields.snippet ?? ''),
    publishedAt: fields.publishedAt ?? null,
  })

  static readonly dedupe = (hits: ReadonlyArray<SearchHit>, limit: number) => {
    const seen = new Set<string>()
    return hits
      .filter(each => {
        if (seen.has(each.url)) return false
        seen.add(each.url)
        return true
      })
      .slice(0, limit)
  }

  static readonly failed = (provider: string, message: string, hint: string, retryAt?: number) =>
    new WebSearchFailed({ provider, message, hint, ...(retryAt === undefined ? {} : { retryAt }) })
}

const statusHint = (provider: string, status: number, free: boolean) =>
  status === 401 || status === 403
    ? free
      ? `${provider} refused this request: retry later, or use another index.`
      : `${provider} rejected the credentials: check the secret the apiKey reference names.`
    : status === 429
      ? `${provider} rate limit reached: retry later, or list another provider first.`
      : `${provider} answered HTTP ${status}: retry, or list another provider first.`

interface ResponseView {
  readonly status: number
  readonly headers: Readonly<Record<string, string>>
  readonly text: string
  readonly now: number
}

/** An index's own limit signal: `true` means limited (Retry-After else a minute), a number is the reset time in epoch ms. */
type LimitReader = (view: ResponseView) => number | true | undefined

const retryAfterAt = (headers: Readonly<Record<string, string>>, now: number): number | undefined => {
  const value = headers['retry-after']?.trim()
  if (value === undefined || value === '') return undefined
  if (/^\d+$/u.test(value)) return now + Number(value) * 1_000
  const date = Date.parse(value)
  return Number.isNaN(date) ? undefined : Math.max(now, date)
}

const remainingIsZero = (headers: Readonly<Record<string, string>>) => {
  for (const [name, value] of Object.entries(headers)) {
    if (name.endsWith('remaining') && value.trim() === '0') return true
  }
  const rateLimit = headers.ratelimit
  return rateLimit !== undefined && /(?:^|;)\s*r=0(?:\s*;|$)/u.test(rateLimit)
}

const send = Effect.fnUntraced(function* (options: {
  readonly provider: string
  readonly request: HttpClientRequest.HttpClientRequest
  readonly free?: boolean
  readonly limit?: LimitReader
}) {
  const client = yield* HttpClient.HttpClient
  const now = yield* Clock.currentTimeMillis
  const response: HttpClientResponse.HttpClientResponse = yield* client.execute(options.request).pipe(
    Effect.provideService(HttpClient.TracerPropagationEnabled, false),
    Effect.timeoutOrElse({
      duration: timeout,
      orElse: () => Effect.fail(ProviderResults.failed(options.provider, `${options.provider} did not answer in time`, 'Retry later.')),
    }),
    Effect.mapError(error =>
      error instanceof WebSearchFailed
        ? error
        : ProviderResults.failed(options.provider, `${options.provider} request failed: ${error.message}`, 'Check the network, then retry.'),
    ),
  )
  const body = yield* response.arrayBuffer.pipe(
    Effect.mapError(error =>
      ProviderResults.failed(options.provider, `${options.provider} request failed: ${error.message}`, 'Check the network, then retry.'),
    ),
  )
  const text = yield* decodeBody(options.provider, new Uint8Array(body))
  const headers = response.headers
  const signal = options.limit?.({ status: response.status, headers, text, now })
  const own = typeof signal === 'number' ? signal : undefined
  const limited = signal !== undefined
  const retryHeader = retryAfterAt(headers, now)
  const retryAt = ProviderResults.boundedAt(retryHeader ?? own ?? now + minute, now)
  const limitFailure = ProviderResults.failed(
    options.provider,
    `${options.provider} rate limit reached`,
    `${options.provider} refused this request: wait until its limit resets, then retry, or use another index.`,
    retryAt,
  )

  if (response.status === 429) return yield* limitFailure
  if (response.status === 503 && (limited || retryHeader !== undefined)) return yield* limitFailure
  if (response.status === 403) {
    if (limited || retryHeader !== undefined || remainingIsZero(headers)) return yield* limitFailure
    if (options.free === true)
      return yield* ProviderResults.failed(
        options.provider,
        `${options.provider} refused this request`,
        `${options.provider} refused us; try it again later, or use another index.`,
        ProviderResults.boundedAt(now + hour, now),
      )
    return yield* ProviderResults.failed(options.provider, `${options.provider} answered HTTP 403`, statusHint(options.provider, 403, false))
  }
  if (response.status >= 400) {
    if (limited) return yield* limitFailure
    return yield* ProviderResults.failed(
      options.provider,
      `${options.provider} answered HTTP ${response.status}`,
      statusHint(options.provider, response.status, options.free === true),
    )
  }
  if (limited) return yield* limitFailure

  return { status: response.status, headers, text }
})

/** Sends one JSON request; transport, status, limit and shape errors are `WebSearchFailed` (with `retryAt` on a limit). */
export const call = Effect.fn('web-tools call')(function* <A>(options: {
  readonly provider: string
  readonly request: HttpClientRequest.HttpClientRequest
  readonly schema: Schema.Codec<A, unknown>
  readonly free?: boolean
  readonly limit?: LimitReader
}) {
  const sent = yield* send(options)
  const value = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(options.schema))(sent.text).pipe(
    Effect.mapError(() =>
      ProviderResults.failed(
        options.provider,
        `${options.provider} returned an unexpected response`,
        'The provider changed its API; report it, and list another provider first meanwhile.',
      ),
    ),
  )

  return { value, headers: sent.headers, status: sent.status }
})

/** Sends one request and answers its body as received (Atom XML, HTML). */
export const callText = Effect.fn('web-tools call text')(function* (options: {
  readonly provider: string
  readonly request: HttpClientRequest.HttpClientRequest
  readonly free?: boolean
  readonly limit?: LimitReader
}) {
  return yield* send(options)
})

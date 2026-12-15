import { Effect, FileSystem, Schema } from 'effect'
import { type Store, Stores } from './store.ts'

/**
 * The endpoints one machine reads the shared result cache from. A fleet may run the coordinator on more than one host
 * (`notre serve` on whichever machine is up, beside the R2 Worker), so the client takes an ordered list, reads from any
 * endpoint that answers and writes to all of them: no host is baked into a machine's configuration, and a coordinator that
 * is down or moved costs one timeout instead of every hit.
 *
 * Order is the fleet's preference, not a requirement: a read tries every endpoint and takes the first answer in list
 * order, each under its own timeout, so a dead host never stalls the others.
 */

/** The optional file form: `{ "urls": ["https://cache-a", "https://cache-b"] }`, named by `NOTRECODE_CACHE_CONFIG`. */
export const CacheUrlsFile = Schema.Struct({ urls: Schema.Array(Schema.String) })
export type CacheUrlsFile = typeof CacheUrlsFile.Type

const noUrls: ReadonlyArray<string> = []

const decodeUrlsFile = Schema.decodeUnknownEffect(Schema.fromJsonString(CacheUrlsFile))

/** One endpoint per entry: comma or whitespace separated, trimmed, without a trailing slash, deduplicated in order. */
const splitUrls = (text: string): ReadonlyArray<string> => {
  const seen = new Set<string>()
  const urls: Array<string> = []
  for (const part of text.split(/[\s,]+/u)) {
    const url = part.trim().replace(/\/+$/u, '')
    if (url === '' || seen.has(url)) continue
    seen.add(url)
    urls.push(url)
  }
  return urls
}

/**
 * The endpoints this process uses, from the environment first, then the file it names. `NOTRECODE_CACHE_URLS` is the
 * ordered list; the older `NOTRECODE_CACHE_URL` still names a single endpoint (one-element list); `NOTRECODE_CACHE_CONFIG`
 * points at a JSON document whose `urls` key lists them. An unreadable or malformed file is "no endpoints", never a
 * crash: the cache is an optimization, and a land that cannot read it still earns every pass.
 */
const cacheUrls = Effect.fn('cache urls')(function* (input: { readonly environment: Readonly<Record<string, string | undefined>> }) {
  const listed = splitUrls(input.environment['NOTRECODE_CACHE_URLS'] ?? '')
  const single = splitUrls(input.environment['NOTRECODE_CACHE_URL'] ?? '')
  if (listed.length > 0) return listed
  if (single.length > 0) return single
  const file = input.environment['NOTRECODE_CACHE_CONFIG'] ?? ''
  if (file === '') return noUrls
  const fs = yield* FileSystem.FileSystem
  const text = yield* fs.readFileString(file).pipe(Effect.orElseSucceed(() => ''))
  if (text === '') return noUrls
  const decoded = yield* decodeUrlsFile(text).pipe(Effect.orElseSucceed(() => ({ urls: noUrls })))

  return splitUrls(decoded.urls.join(','))
})

/** `NOTRECODE_CACHE_TIMEOUT_MS`: how long one endpoint may take before a read gives up on it (default 5 s, per endpoint). */
const readTimeoutOf = (environment: Readonly<Record<string, string | undefined>>): number | undefined => {
  const raw = environment['NOTRECODE_CACHE_TIMEOUT_MS'] ?? ''
  if (!/^\d+$/u.test(raw)) return undefined
  const millis = Number(raw)
  return millis > 0 ? millis : undefined
}

/**
 * One remote store per endpoint, in list order, each with its own read timeout. Writes fan out to every one of them
 * (`cache.ts`'s `remember` runs `put` on every store), so a fleet whose coordinator moved keeps its passes in every
 * place a client was configured to know about.
 */
const remoteStores = (input: {
  readonly urls: ReadonlyArray<string>
  readonly token: string
  readonly team: string
  readonly canWrite: boolean
  readonly readTimeoutMs?: number | undefined
}): ReadonlyArray<Store> =>
  input.urls.map(url => Stores.httpStore({ url, token: input.token, team: input.team, canWrite: input.canWrite, readTimeoutMs: input.readTimeoutMs }))

/** The cache endpoints a process reads and writes, from its environment or the file it names. */
export const CacheUrls = { splitUrls, cacheUrls, readTimeoutOf, remoteStores } as const

import { Clock, Effect, Option, Schema, Semaphore, Stream } from 'effect'
import { FetchHttpClient, HttpClient } from 'effect/http'
import type { VersionRow } from './version-contract.ts'

export type Registry = { readonly kind: 'npm' | 'pypi'; readonly pkg: string }
type Latest = Pick<VersionRow, 'latestState' | 'latest' | 'latestSource' | 'latestTrust' | 'latestObservedAt' | 'latestExpiresAt'>

export const RegistryVersion = Schema.String.check(Schema.isPattern(/^[0-9]{1,9}(?:\.[0-9]{1,9}){1,3}(?:[A-Za-z0-9.+!-]{1,64})?$/u))
const NpmVersion = Schema.fromJsonString(Schema.Struct({ version: RegistryVersion }))
const PythonVersion = Schema.fromJsonString(Schema.Struct({ info: Schema.Struct({ version: RegistryVersion }) }))

export const boundedText = <E>(stream: Stream.Stream<Uint8Array, E>, limit: number) =>
  stream.pipe(
    Stream.decodeText(),
    Stream.runFoldEffect(
      () => '',
      (text, chunk) => (text.length + chunk.length > limit ? Effect.fail('output-limit' as const) : Effect.succeed(text + chunk)),
    ),
  )

const query = Effect.fn('harness registry lookup')(function* (options: {
  readonly registry: Registry
  readonly source: string
  readonly client: HttpClient.HttpClient
  readonly timeoutMs: number
}) {
  return yield* Effect.gen(function* () {
    const response = yield* options.client.get(options.source, { headers: { accept: 'application/json' } })
    if (response.status !== 200) return { latestState: 'unavailable' } as const
    const document = yield* boundedText(response.stream, 1024 * 1024)
    if (options.registry.kind === 'npm') {
      const parsed = yield* Schema.decodeUnknownEffect(NpmVersion)(document)
      return { latest: parsed.version, latestState: 'fresh' } as const
    }
    const parsed = yield* Schema.decodeUnknownEffect(PythonVersion)(document)

    return { latest: parsed.info.version, latestState: 'fresh' } as const
  }).pipe(
    Effect.scoped,
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: 'error', credentials: 'omit' }),
    Effect.catch(() => Effect.succeed({ latestState: 'unavailable' } as const)),
    Effect.timeoutOrElse({ duration: options.timeoutMs, orElse: () => Effect.succeed({ latestState: 'timeout' } as const) }),
  )
})

/**
 * The registry answers a row shows, by package, with the TTL a person can turn down (`versionCacheTtlMs`) and a lock so
 * one lookup per package is in flight. `read` waits for a lookup when the caller asked (`refresh`: the panel's Check for
 * updates); `refresh` fills what it has now and looks up in a fiber someone else waits for, so the next read has the
 * answer and a retired row does not hold the reader. A TTL that only grows (`Math.max`) keeps a long-lived process from
 * forgetting a version because its configuration was re-read.
 */
export const makeVersionRegistry = (options: { readonly ttlMs: number; readonly timeoutMs: number; readonly client: Option.Option<HttpClient.HttpClient> }) => {
  interface Entry {
    readonly lock: Semaphore.Semaphore
    result?: Latest
    /** When a failed lookup may be tried again, so an offline machine does not look one up on every read. */
    retryAt: number
    inflight?: Effect.Effect<Latest>
  }
  const entries = new Map<string, Entry>()
  const sourceOf = (registry: Registry) =>
    registry.kind === 'npm' ? `https://registry.npmjs.org/${encodeURIComponent(registry.pkg)}/latest` : `https://pypi.org/pypi/${registry.pkg}/json`

  /** One lookup per entry: callers that arrive while it runs wait for the same fiber instead of starting another. */
  const fill = (entry: Entry, registry: Registry, source: string) => {
    const running = entry.inflight
    if (running !== undefined) return running
    const lookup = entry.lock
      .withPermit(
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis
          const cached = entry.result
          if (cached !== undefined && (cached.latestExpiresAt ?? 0) > now) return cached
          const offline = { latestState: 'offline', latestSource: source } as const
          const stale = cached?.latest === undefined ? undefined : { ...cached, latestState: 'stale' as const }
          if (entry.retryAt > now) return stale ?? cached ?? offline
          const client = Option.isSome(options.client) ? options.client.value : yield* HttpClient.HttpClient.pipe(Effect.provide(FetchHttpClient.layer))
          const answer = yield* query({ registry, source, client, timeoutMs: options.timeoutMs }).pipe(
            Effect.annotateSpans({ registry: registry.kind, package: registry.pkg }),
          )
          const observedAt = yield* Clock.currentTimeMillis

          if ('latest' in answer) {
            entry.result = {
              ...answer,
              latestSource: source,
              latestTrust: 'untrusted',
              latestObservedAt: observedAt,
              latestExpiresAt: observedAt + options.ttlMs,
            }
            return entry.result
          }
          entry.retryAt = observedAt + Math.min(options.ttlMs, 60_000)
          entry.result = stale ?? { ...answer, latestSource: source }
          return entry.result
        }),
      )
      .pipe(
        Effect.ensuring(
          Effect.sync(() => {
            delete entry.inflight
          }),
        ),
      )
    entry.inflight = lookup
    return lookup
  }

  const rowOf = (registry: Registry | undefined, refresh: boolean): Effect.Effect<Latest> => {
    if (registry === undefined) return Effect.succeed({ latestState: 'unsupported' })
    const source = sourceOf(registry)
    const existing = entries.get(source)
    const entry: Entry = existing ?? { lock: Semaphore.makeUnsafe(1), retryAt: 0 }
    if (existing === undefined) entries.set(source, entry)
    return Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      const cached = entry.result
      const fresh = cached !== undefined && (cached.latestExpiresAt ?? 0) > now
      const offline = { latestState: 'offline', latestSource: source } as const
      if (!refresh) {
        if (fresh) return cached
        // Past its TTL (or never looked up): the row answers now with what it has and the next read finds the newer
        // answer this lookup fills, so a screen that scrolled away never holds a fiber.
        if (entry.inflight === undefined && entry.retryAt <= now)
          yield* Effect.forkChild(fill(entry, registry, source).pipe(Effect.orDie), { startImmediately: true })
        if (cached === undefined) return offline
        return { ...cached, latestState: fresh ? cached.latestState : ('stale' as const) }
      }
      return yield* fill(entry, registry, source)
    })
  }
  /** Rows for several packages at once; the same package asked for twice in one pass costs one lookup. */
  const rows = Effect.fnUntraced(function* (asked: ReadonlyArray<{ readonly registry: Registry | undefined }>, refresh: boolean) {
    return yield* Effect.forEach(asked, ask => rowOf(ask.registry, refresh), { concurrency: 'unbounded' })
  })
  return { rows, row: rowOf }
}

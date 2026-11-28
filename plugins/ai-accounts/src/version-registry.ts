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

export const makeVersionRegistry = (options: { readonly ttlMs: number; readonly timeoutMs: number; readonly client: Option.Option<HttpClient.HttpClient> }) => {
  const entries = new Map<string, { readonly lock: Semaphore.Semaphore; result?: Latest; retryAt: number }>()
  return Effect.fnUntraced(function* (registry: Registry | undefined, refresh: boolean): Effect.fn.Return<Latest> {
    if (registry === undefined) return { latestState: 'unsupported' }
    const source =
      registry.kind === 'npm' ? `https://registry.npmjs.org/${encodeURIComponent(registry.pkg)}/latest` : `https://pypi.org/pypi/${registry.pkg}/json`
    const existing = entries.get(source)
    const entry = existing ?? { lock: Semaphore.makeUnsafe(1), retryAt: 0 }
    if (existing === undefined) entries.set(source, entry)
    return yield* entry.lock.withPermit(
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis
        const cached = entry.result
        if (cached !== undefined && (cached.latestExpiresAt ?? 0) > now) return cached
        const offline = { latestState: 'offline', latestSource: source } as const
        const stale = cached?.latest === undefined ? undefined : { ...cached, latestState: 'stale' as const }
        if (!refresh) return stale ?? offline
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
  })
}

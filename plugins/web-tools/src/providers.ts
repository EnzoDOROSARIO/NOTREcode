import { contribute } from '@notrecode/kernel/contribution'
import { Effect, Redacted, Schema } from 'effect'
import { HttpClient, HttpClientRequest } from 'effect/http'
import type { ProviderConfig, ProviderId, WebToolsConfig } from './config.ts'
import { defineSearchProvider, type ProviderSearchInput, registerSearchProvider } from './contracts.ts'
import { type FreeIndexId, freeIndexes } from './free-indexes.ts'
import { call, callText, ProviderResults, websearchUserAgent } from './provider-call.ts'

/**
 * The built-in search providers. Each is its own operation (`web.provider.<id>`) and registers itself in
 * `web.providers`, exactly as a third-party provider plugin would; `web.search` knows none of them by name.
 *
 * Request and response shapes: Brave Web Search API v1, Tavily `/search`, Exa `/search`, SearXNG `format=json`, and the
 * DuckDuckGo HTML endpoint (no key; its markup is scraped, so it is the least stable and only used when configured).
 * Brave's snippet clean-up follows `@dshfiles/web-search-brave` (MIT).
 */

export type ResolveSecret = (ref: string) => Effect.Effect<Redacted.Redacted<string>, { readonly message: string }>

interface Builtin {
  readonly id: ProviderId
  readonly name: string
  readonly setup: string
}

export const builtinProviders: ReadonlyArray<Builtin> = [
  { id: 'brave', name: 'Brave Search', setup: 'key secret:BRAVE (NOTRECODE_SECRET_BRAVE)' },
  { id: 'tavily', name: 'Tavily', setup: 'key secret:TAVILY (NOTRECODE_SECRET_TAVILY)' },
  { id: 'exa', name: 'Exa', setup: 'key secret:EXA (NOTRECODE_SECRET_EXA)' },
  { id: 'searxng', name: 'SearXNG', setup: 'url of your instance, JSON format enabled' },
  { id: 'duckduckgo', name: 'DuckDuckGo (HTML)', setup: 'no key; scrapes the HTML page' },
]

const BraveResponse = Schema.Struct({
  web: Schema.optionalKey(
    Schema.Struct({
      results: Schema.optionalKey(
        Schema.Array(
          Schema.Struct({
            title: Schema.optionalKey(Schema.String),
            url: Schema.String,
            description: Schema.optionalKey(Schema.String),
            page_age: Schema.optionalKey(Schema.String),
            age: Schema.optionalKey(Schema.String),
          }),
        ),
      ),
    }),
  ),
})

const TavilyResponse = Schema.Struct({
  results: Schema.Array(
    Schema.Struct({
      title: Schema.optionalKey(Schema.NullOr(Schema.String)),
      url: Schema.String,
      content: Schema.optionalKey(Schema.NullOr(Schema.String)),
      published_date: Schema.optionalKey(Schema.NullOr(Schema.String)),
    }),
  ),
})

const ExaResponse = Schema.Struct({
  results: Schema.Array(
    Schema.Struct({
      title: Schema.optionalKey(Schema.NullOr(Schema.String)),
      url: Schema.String,
      text: Schema.optionalKey(Schema.NullOr(Schema.String)),
      summary: Schema.optionalKey(Schema.NullOr(Schema.String)),
      highlights: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
      publishedDate: Schema.optionalKey(Schema.NullOr(Schema.String)),
    }),
  ),
})

const SearxngResponse = Schema.Struct({
  results: Schema.Array(
    Schema.Struct({
      title: Schema.optionalKey(Schema.String),
      url: Schema.String,
      content: Schema.optionalKey(Schema.String),
      publishedDate: Schema.optionalKey(Schema.NullOr(Schema.String)),
    }),
  ),
})

const keyOf = (provider: string, ref: string, resolveSecret: ResolveSecret | undefined) =>
  resolveSecret === undefined
    ? Effect.fail(
        ProviderResults.failed(
          provider,
          `${provider} needs ${ref}, but this runtime resolves no secrets`,
          'Run web.search inside the NOTREcode runtime, which resolves secret: references.',
        ),
      )
    : resolveSecret(ref).pipe(
        Effect.mapError(error =>
          ProviderResults.failed(
            provider,
            error.message,
            `Export the variable for ${ref} in the server's environment, or map it with \`notre config edit\` under secrets.`,
          ),
        ),
      )

const searchWith = (config: ProviderConfig, input: ProviderSearchInput, resolveSecret: ResolveSecret | undefined) =>
  Effect.gen(function* () {
    const limit = input.limit
    switch (config.id) {
      case 'brave': {
        const key = yield* keyOf('brave', config.apiKey, resolveSecret)
        const request = HttpClientRequest.get(config.endpoint ?? 'https://api.search.brave.com/res/v1/web/search').pipe(
          HttpClientRequest.setUrlParams({ q: input.query, count: String(limit), safesearch: config.safesearch ?? 'moderate' }),
          HttpClientRequest.acceptJson,
          HttpClientRequest.setHeader('x-subscription-token', Redacted.value(key)),
        )
        const { value: body } = yield* call({ provider: 'brave', request, schema: BraveResponse })
        return (body.web?.results ?? []).map(each =>
          ProviderResults.hit({ title: each.title, url: each.url, snippet: each.description, publishedAt: each.page_age ?? each.age }),
        )
      }
      case 'tavily': {
        const key = yield* keyOf('tavily', config.apiKey, resolveSecret)
        const request = yield* HttpClientRequest.post(config.endpoint ?? 'https://api.tavily.com/search').pipe(
          HttpClientRequest.acceptJson,
          HttpClientRequest.bearerToken(Redacted.value(key)),
          HttpClientRequest.bodyJson({ query: input.query, max_results: limit, search_depth: 'basic' }),
          Effect.mapError(() => ProviderResults.failed('tavily', 'the Tavily request could not be encoded', 'Shorten the query and retry.')),
        )
        const { value: body } = yield* call({ provider: 'tavily', request, schema: TavilyResponse })
        return body.results.map(each => ProviderResults.hit({ title: each.title, url: each.url, snippet: each.content, publishedAt: each.published_date }))
      }
      case 'exa': {
        const key = yield* keyOf('exa', config.apiKey, resolveSecret)
        const request = yield* HttpClientRequest.post(config.endpoint ?? 'https://api.exa.ai/search').pipe(
          HttpClientRequest.acceptJson,
          HttpClientRequest.setHeader('x-api-key', Redacted.value(key)),
          HttpClientRequest.bodyJson({ query: input.query, numResults: limit, contents: { highlights: true } }),
          Effect.mapError(() => ProviderResults.failed('exa', 'the Exa request could not be encoded', 'Shorten the query and retry.')),
        )
        const { value: body } = yield* call({ provider: 'exa', request, schema: ExaResponse })
        return body.results.map(each =>
          ProviderResults.hit({
            title: each.title,
            url: each.url,
            snippet: each.highlights?.join(' … ') ?? each.summary ?? each.text,
            publishedAt: each.publishedDate,
          }),
        )
      }
      case 'searxng': {
        const request = HttpClientRequest.get(new URL('search', config.url.endsWith('/') ? config.url : `${config.url}/`)).pipe(
          HttpClientRequest.setUrlParams({ q: input.query, format: 'json' }),
          HttpClientRequest.acceptJson,
        )
        const { value: body } = yield* call({ provider: 'searxng', request, schema: SearxngResponse }).pipe(
          Effect.mapError(error =>
            error.message.includes('HTTP 403')
              ? ProviderResults.failed('searxng', error.message, 'Enable the JSON format on the instance: add json to search.formats in its settings.yml.')
              : error,
          ),
        )
        return body.results.map(each => ProviderResults.hit({ title: each.title, url: each.url, snippet: each.content, publishedAt: each.publishedDate }))
      }
      case 'duckduckgo': {
        const request = HttpClientRequest.get(config.endpoint ?? 'https://html.duckduckgo.com/html/').pipe(
          HttpClientRequest.setUrlParams({ q: input.query }),
          HttpClientRequest.setHeaders({ accept: 'text/html', 'user-agent': websearchUserAgent }),
        )
        const { text: html } = yield* callText({ provider: 'duckduckgo', request, free: true })
        // The HTML parser loads with the scraper on the first DuckDuckGo result, not at boot.
        return (yield* Effect.promise(() => import('./duckduckgo.ts'))).parseDuckDuckGo(html).map(each => ProviderResults.hit(each))
      }
    }
  }).pipe(
    Effect.map(hits => ({ results: ProviderResults.dedupe(hits, input.limit) })),
    Effect.tap(output => Effect.annotateCurrentSpan({ results: output.results.length })),
    Effect.withSpan('web search provider', { attributes: { provider: config.id, limit: input.limit } }),
  )

/**
 * The built-ins as providers: each configured one gets its operation and implementation; every built-in is registered,
 * so `web.providers` also lists the unconfigured ones with how to set them up. The free indexes are registered the same
 * way, each on unless switched off in `freeIndexes`.
 */
export const builtinProviderPlan = (settings: WebToolsConfig, options: { readonly endpoints?: Readonly<Partial<Record<FreeIndexId, string>>> } = {}) => {
  const configured = settings.search?.providers ?? []
  const active = configured.flatMap(config => {
    const builtin = builtinProviders.find(each => each.id === config.id)
    return builtin === undefined ? [] : [{ builtin, config, operation: defineSearchProvider(config.id) }]
  })
  const idle = builtinProviders.filter(each => !configured.some(config => config.id === each.id))
  const freeConfig = settings.freeIndexes ?? {}
  const free = freeIndexes.map(index => {
    const enabled = freeConfig[index.id] !== false
    const operation = defineSearchProvider(index.id)
    return { index, enabled, operation }
  })
  const activeFree = free.filter(each => each.enabled)
  return {
    operations: [...active.map(each => each.operation), ...activeFree.map(each => each.operation)],
    contributions: (options2: { readonly resolveSecret: ResolveSecret | undefined; readonly http: HttpClient.HttpClient }) => [
      ...active.flatMap(each => [
        contribute(each.operation).impl({
          name: each.builtin.id,
          run: input => searchWith(each.config, input, options2.resolveSecret).pipe(Effect.provideService(HttpClient.HttpClient, options2.http)),
        }),
        registerSearchProvider({ id: each.builtin.id, name: each.builtin.name, operation: each.operation.id, configured: true, setup: each.builtin.setup }),
      ]),
      ...idle.map(each => registerSearchProvider({ id: each.id, name: each.name, operation: `web.provider.${each.id}`, configured: false, setup: each.setup })),
      ...free.flatMap(each => {
        const shared = {
          id: each.index.id,
          name: each.index.name,
          free: true,
          kinds: each.index.kinds,
          limits: each.index.limits,
        }
        if (!each.enabled)
          return [
            registerSearchProvider({
              ...shared,
              operation: `web.provider.${each.index.id}`,
              configured: false,
              setup: `off: freeIndexes.${each.index.id}`,
            }),
          ]
        return [
          contribute(each.operation).impl({
            name: each.index.id,
            run: input =>
              each.index.search({ query: input.query, limit: input.limit, endpoint: options.endpoints?.[each.index.id] }).pipe(
                Effect.provideService(HttpClient.HttpClient, options2.http),
                Effect.map(output => ({
                  results: output.hits,
                  ...(output.pausedUntil === undefined ? {} : { pausedUntil: output.pausedUntil }),
                })),
              ),
          }),
          registerSearchProvider({
            ...shared,
            operation: each.operation.id,
            configured: true,
            setup: 'no key needed',
          }),
        ]
      }),
    ],
  }
}

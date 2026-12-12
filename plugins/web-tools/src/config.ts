import { secretReferenceFormat } from '@notrecode/runtime-contracts/secret-reference'
import { settingKindKey } from '@notrecode/runtime-contracts/settings'
import { Schema } from 'effect'
import { maxBytesCeiling, maxSearchResults } from './contracts.ts'

const SecretRef = Schema.String.check(
  Schema.isPattern(/^secret:[\w.-]+$/u, { message: 'an API key is a secret reference such as secret:BRAVE, never the key itself' }),
).annotate({ format: secretReferenceFormat, [settingKindKey]: 'secret' })
const Endpoint = Schema.String.check(Schema.isPattern(/^https?:\/\//u, { message: 'an endpoint is an http(s) URL' }))

export const ProviderConfig = Schema.Union([
  Schema.Struct({
    id: Schema.Literal('brave'),
    apiKey: SecretRef,
    endpoint: Schema.optionalKey(Endpoint),
    safesearch: Schema.optionalKey(Schema.Literals(['off', 'moderate', 'strict'])),
  }),
  Schema.Struct({ id: Schema.Literal('tavily'), apiKey: SecretRef, endpoint: Schema.optionalKey(Endpoint) }),
  Schema.Struct({ id: Schema.Literal('exa'), apiKey: SecretRef, endpoint: Schema.optionalKey(Endpoint) }),
  /** A SearXNG instance with the JSON format enabled (`search.formats: [html, json]` in its settings.yml). */
  Schema.Struct({ id: Schema.Literal('searxng'), url: Endpoint }),
  Schema.Struct({ id: Schema.Literal('duckduckgo'), endpoint: Schema.optionalKey(Endpoint) }),
])
export type ProviderConfig = typeof ProviderConfig.Type
export type ProviderId = ProviderConfig['id']

/** `plugins.builtin.web-tools.config`. Every field is optional; the defaults are safe for an agent on a laptop. */
export const WebToolsConfig = Schema.Struct({
  /** Web fetch: the body and character limits, timeout, redirect hops, allowed hosts and the ETag response cache. */
  fetch: Schema.optionalKey(
    Schema.Struct({
      /** Body bytes read per response; the rest is dropped and `truncated` is set. Default 5 MiB. */
      maxBytes: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1_024, maximum: maxBytesCeiling }))).annotate({
        description: 'Body bytes read per response; the rest is dropped and `truncated` is set. Default 5 MiB.',
      }),
      /** Characters of content returned. Default 100000. */
      maxChars: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 1_000_000 }))).annotate({
        description: 'Characters of content returned. Default 100000.',
      }),
      /** The whole fetch, redirects and body included. Default 30000. */
      timeoutMillis: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 10, maximum: 300_000 }))).annotate({
        description: 'The whole fetch, redirects and body included. Default 30000.',
      }),
      /** Redirect hops followed, each checked by the address guard. Default 5. */
      maxRedirects: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 20 }))).annotate({
        description: 'Redirect hops followed, each checked by the address guard. Default 5.',
      }),
      /** Hosts, IPs or CIDR ranges reachable despite being private or loopback (an intranet, a local dev server). Default none. */
      allowHosts: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)).annotate({
        description: 'Hosts, IPs or CIDR ranges reachable despite being private or loopback (an intranet, a local dev server). Default none.',
      }),
      /** Responses kept in memory; 0 turns the cache off. Default 64. */
      cacheEntries: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1_000 }))).annotate({
        description: 'Responses kept in memory; 0 turns the cache off. Default 64.',
      }),
      /** Seconds a cached response is served before it is revalidated with its ETag or Last-Modified. Default 900. */
      cacheSeconds: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 86_400 }))).annotate({
        description: 'Seconds a cached response is served before it is revalidated with its ETag or Last-Modified. Default 900.',
      }),
      userAgent: Schema.optionalKey(Schema.NonEmptyString),
    }).annotate({ description: 'Web fetch: the body and character limits, timeout, redirect hops, allowed hosts and the ETag response cache.' }),
  ),
  /** Web search: the providers tried, in order, and the default result limit. */
  search: Schema.optionalKey(
    Schema.Struct({
      /** Providers tried in this order; keys are `secret:` references. None configured: web.search says how to add one. */
      providers: Schema.optionalKey(Schema.Array(ProviderConfig)).annotate({
        description: 'Providers tried in this order; keys are `secret:` references. None configured: web.search says how to add one.',
      }),
      /** Results returned when the call sets no `limit`. Default 8. */
      maxResults: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: maxSearchResults }))).annotate({
        description: 'Results returned when the call sets no `limit`. Default 8.',
      }),
    }).annotate({ description: 'Web search: the providers tried, in order, and the default result limit.' }),
  ),
})
export type WebToolsConfig = typeof WebToolsConfig.Type

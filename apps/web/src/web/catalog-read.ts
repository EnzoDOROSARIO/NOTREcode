import { DiscoverProjection } from '@maocode/discover-ui/catalog'
import { Effect, Schema } from 'effect'
import { HttpClient, HttpClientResponse } from 'effect/http'

/**
 * The page's own `catalog.json`, the docs build's output served beside the app (`DiscoverProjection`). One read for both
 * panels that show it — Discover's list and the first-run card's feature lines — over the page's `HttpClient`, so a
 * refusal is a typed failure with a hint instead of an empty object: a dev server answers an unknown path with the app's
 * own HTML, and a catalog read as `{}` hides a broken docs build behind panels that look merely empty.
 */
export class CatalogUnreachable extends Schema.TaggedError<CatalogUnreachable>()('CatalogUnreachable', {
  message: Schema.String,
  hint: Schema.String,
}) {}

/** Where the shared catalog sits: beside the page that draws it, whatever path the app was served from. */
export const catalogUrl = (): URL => new URL('catalog.json', globalThis.location.href)

/** What a person can do about it: the docs build writes the file, and the page reads it again on reload. */
const serveHint = (url: URL): string => `Serve ${url.pathname} beside the app: \`node --run docs:build\` writes it, then reload this page.`

/** One line for what went wrong, which is the status or the decode's own words. */
const said = (cause: unknown): string =>
  typeof cause === 'object' && cause !== null && 'message' in cause && typeof cause.message === 'string' ? cause.message : String(cause)

const unreachable = (url: URL, cause: unknown): CatalogUnreachable =>
  new CatalogUnreachable({ message: `${url.pathname} did not answer the catalog (${said(cause)})`, hint: serveHint(url) })

/**
 * Reads the projection at `url` once, decoded at the boundary: whatever answers — a 404, a page of HTML, a projection
 * from another version — fails with `CatalogUnreachable` and the one step that fixes it. The caller provides the
 * `HttpClient` at its mount (`FetchHttpClient.layer` in the browser), so the read itself has no platform services of its
 * own and a test reads it through the client it supplies.
 */
export const readCatalog = Effect.fn('catalog read')(function* (url: URL) {
  const client = yield* HttpClient.HttpClient
  const response = yield* client.get(url).pipe(Effect.mapError(cause => unreachable(url, cause)))
  if (response.status < 200 || response.status >= 300)
    return yield* Effect.fail(new CatalogUnreachable({ message: `${url.pathname} answered ${response.status}`, hint: serveHint(url) }))
  return yield* HttpClientResponse.schemaBodyJson(DiscoverProjection)(response).pipe(Effect.mapError(cause => unreachable(url, cause)))
})

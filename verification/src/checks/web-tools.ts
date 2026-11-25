import * as NodeDns from '@effect/platform-node/NodeDns'
import { makeKernel } from '@maocode/kernel'
import { webFetch, webSearch, webToolsPlugin } from '@maocode/web-tools'
import { Effect, Redacted } from 'effect'
import { type Check, CheckFailure, Checks } from '../check.ts'

const failure = (what: string) => (error: { readonly message: string; readonly _tag?: string }) =>
  new CheckFailure({
    message: `${what}: ${error.message}`,
    hint: 'hint' in error && typeof error.hint === 'string' ? error.hint : 'Rerun with --only and read the error.',
  })

/**
 * `plugins/web-tools/README.md` Open 1: the providers are tested against a local server speaking each provider's shape,
 * not against the real API. With `MAOCODE_SECRET_BRAVE` set (what `secret:BRAVE` resolves to), this sends one real
 * Brave query through `web.search` and asserts normalized hits.
 */
export const braveSearch: Check = {
  id: 'web-tools/brave-search',
  title: 'A real Brave query through web.search returns normalized hits',
  cost: 'tokens',
  ledger: 'WT1',
  requires: { env: ['MAOCODE_SECRET_BRAVE'], note: 'one Brave Search API query (free tier: 2000 a month)' },
  run: context =>
    Effect.gen(function* () {
      const key = context.env['MAOCODE_SECRET_BRAVE'] ?? ''
      const kernel = yield* makeKernel([
        webToolsPlugin({
          expose: false,
          config: { search: { providers: [{ id: 'brave', apiKey: 'secret:BRAVE' }] } },
          resolveSecret: () => Effect.succeed(Redacted.make(key)),
        }),
      ]).pipe(Effect.mapError(failure('the web-tools plugin did not load')))
      const found = yield* kernel.invoke(webSearch, { query: 'effect typescript library', limit: 5 }).pipe(Effect.mapError(failure('web.search failed')))
      yield* Checks.requireThat(found.provider === 'brave', `answered by ${found.provider}, not brave`)
      yield* Checks.requireThat(found.results.length > 0, 'Brave returned no hits for a common query')
      yield* Checks.requireThat(
        found.results.every(hit => hit.url.startsWith('http') && hit.title !== '' && !hit.snippet.includes('<')),
        'a hit is not normalized (missing url or title, or markup left in the snippet)',
        JSON.stringify(found.results[0]),
      )
      return Checks.passed(`brave answered ${found.results.length} normalized hits`, found.results.map(hit => `${hit.title} — ${hit.url}`).join('\n'))
    }),
}

/**
 * The address guard resolves host names with the platform resolver before fetching (`fetcher.ts`); tests use a static
 * resolver. This fetches a public page over the real network and DNS, and asserts the guard let it through and the
 * extraction produced markdown.
 */
export const fetchPublic: Check = {
  id: 'web-tools/fetch-public',
  title: 'web.fetch reads a public page through real DNS and the address guard',
  cost: 'none',
  ledger: 'WT2',
  requires: { note: 'network access to example.com' },
  run: () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([webToolsPlugin({ expose: false, dns: NodeDns.layer })]).pipe(
        Effect.mapError(failure('the web-tools plugin did not load')),
      )
      const page = yield* kernel.invoke(webFetch, { url: 'https://example.com/' }).pipe(Effect.mapError(failure('web.fetch failed')))
      yield* Checks.requireThat(page.status === 200, `example.com answered ${page.status}`)
      yield* Checks.requireThat(page.title === 'Example Domain', `the title is ${page.title ?? 'missing'}, not Example Domain`)
      yield* Checks.requireThat(page.content.includes('documentation examples'), 'the extracted markdown lacks the page text', Checks.quote(page.content, 6))
      const local = yield* Effect.exit(kernel.invoke(webFetch, { url: 'http://localhost/' }))
      yield* Checks.requireThat(local._tag === 'Failure', 'localhost was fetched: the guard did not refuse it')
      return Checks.passed('example.com fetched and extracted; localhost refused', Checks.quote(page.content, 4))
    }),
}

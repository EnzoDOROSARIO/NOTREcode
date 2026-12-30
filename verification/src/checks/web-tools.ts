import * as NodeDns from '@effect/platform-node/NodeDns'
import { layerNodeHttpOptions } from '@effect/platform-node/NodeHttpClient'
import { makeKernel } from '@notrecode/kernel/kernel'
import { webFetch, webSearch, webToolsPlugin } from '@notrecode/web-tools'
import { WebSearchFailed, WebSearchUnavailable, type SearchProvider, webProviders } from '@notrecode/web-tools/contracts'
import { Cause, Context, Effect, Exit, FileSystem, Layer, Option, Path, Redacted, Schema } from 'effect'
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from 'effect/http'
import { type InvokeError, type WireError } from '@notrecode/kernel/errors'
import { type Check, CheckFailure, Checks } from '../check.ts'

/** What `web.search` can fail with in this check: the search's own failures, a timeout, or the kernel's refusal. */
type SearchFailure = Cause.TimeoutError | WebSearchFailed | WebSearchUnavailable | InvokeError | WireError

const failure = (what: string) => (error: { readonly message: string; readonly _tag?: string }) =>
  new CheckFailure({
    message: `${what}: ${error.message}`,
    hint: 'hint' in error && typeof error.hint === 'string' ? error.hint : 'Rerun with --only and read the error.',
  })

/** The query and endpoint the Brave provider itself uses, so the recorded answer is that provider's answer. */
const braveQuery = 'effect typescript library'
const braveEndpoint = 'https://api.search.brave.com/res/v1/web/search'

/**
 * The raw answer, kept next to the feature (`verification/artifacts/web-tools/brave-<date>.json`) so a later reader can
 * see what the API really sent on the day the check passed, without spending another query on it.
 */
const recordBraveAnswer = (input: { readonly repoRoot: string; readonly raw: string }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = path.join(input.repoRoot, 'verification', 'artifacts', 'web-tools')
    const file = path.join(directory, `brave-${new Date().toISOString().slice(0, 10)}.json`)
    yield* fs.makeDirectory(directory, { recursive: true })
    yield* fs.writeFileString(file, `${input.raw}\n`)

    return path.relative(input.repoRoot, file)
  }).pipe(
    Effect.mapError(
      error =>
        new CheckFailure({
          message: `the Brave answer could not be recorded: ${error.message}`,
          hint: 'Check that the checkout is writable: the record is the evidence plans/17 WT1 asks for.',
        }),
    ),
  )

/**
 * `plugins/web-tools/README.md` Open 1: the providers are tested against a local server speaking each provider's shape,
 * not against the real API. With `NOTRECODE_SECRET_BRAVE` set (what `secret:BRAVE` resolves to), this sends one real
 * Brave query, records the raw answer as evidence (WT1), and asserts that answer normalizes into hits through
 * `web.search` (WT1). The recorded file is replayed to `web.search`, so one query pays for both halves.
 */
export const braveSearch: Check = {
  id: 'web-tools/brave-search',
  title: 'A real Brave query through web.search returns normalized hits',
  cost: 'tokens',
  ledger: 'WT1',
  requires: { env: ['NOTRECODE_SECRET_BRAVE'], note: 'one Brave Search API query (free tier: 2000 a month)' },
  run: context =>
    Effect.gen(function* () {
      const key = context.env['NOTRECODE_SECRET_BRAVE'] ?? ''
      // One real query, sent the way the provider sends it, so the bytes saved below are the bytes it reads.
      const http = Context.get(yield* Layer.build(FetchHttpClient.layer), HttpClient.HttpClient)
      const response = yield* http
        .execute(
          HttpClientRequest.get(braveEndpoint).pipe(
            HttpClientRequest.setUrlParams({ q: braveQuery, count: '5', safesearch: 'moderate' }),
            HttpClientRequest.acceptJson,
            HttpClientRequest.setHeader('x-subscription-token', key),
          ),
        )
        .pipe(Effect.mapError(failure('the Brave API request failed')))
      const raw = yield* response.text.pipe(Effect.mapError(failure('reading the Brave answer failed')))
      yield* Checks.requireThat(response.status < 400, `Brave answered HTTP ${response.status}`, Checks.quote(raw))
      const recorded = yield* recordBraveAnswer({ repoRoot: context.repoRoot, raw })
      // The saved answer is what `web.search` normalizes: the replay client answers the provider's own request with it.
      const replay = HttpClient.make(request =>
        Effect.succeed(HttpClientResponse.fromWeb(request, new Response(raw, { status: 200, headers: { 'content-type': 'application/json' } }))),
      )
      const kernel = yield* makeKernel([
        webToolsPlugin({
          expose: false,
          http: Layer.succeed(HttpClient.HttpClient, replay),
          config: { search: { providers: [{ id: 'brave', apiKey: 'secret:BRAVE' }] } },
          resolveSecret: () => Effect.succeed(Redacted.make(key)),
        }),
      ]).pipe(Effect.mapError(failure('the web-tools plugin did not load')))
      const found = yield* kernel.invoke(webSearch, { query: braveQuery, limit: 5 }).pipe(Effect.mapError(failure('web.search failed')))
      yield* Checks.requireThat(found.provider === 'brave', `answered by ${found.provider}, not brave`)
      yield* Checks.requireThat(found.results.length > 0, 'Brave returned no hits for a common query', Checks.quote(raw, 4))
      yield* Checks.requireThat(
        found.results.every(hit => hit.url.startsWith('http') && hit.title !== '' && !hit.snippet.includes('<')),
        'a hit is not normalized (missing url or title, or markup left in the snippet)',
        JSON.stringify(found.results[0]),
      )

      return Checks.passed(
        `brave answered ${found.results.length} normalized hits, recorded in ${recorded}`,
        found.results.map(hit => `${hit.title} — ${hit.url}`).join('\n'),
      )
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

const freeIndexQueries = {
  web: 'raft consensus algorithm',
  papers: 'raft consensus',
  code: 'raft',
  models: 'whisper',
} as const

const queryFor = (provider: SearchProvider) => {
  const kinds = provider.kinds ?? []
  if (kinds.includes('web')) return { about: 'web' as const, query: freeIndexQueries.web }
  if (kinds.includes('papers')) return { about: 'papers' as const, query: freeIndexQueries.papers }
  if (kinds.includes('code')) return { about: 'code' as const, query: freeIndexQueries.code }
  return { about: 'models' as const, query: freeIndexQueries.models }
}

const invalidHitOf = (hit: { readonly url: string; readonly title: string; readonly snippet: string }) => {
  const problems: Array<string> = []
  if (!hit.url.startsWith('http')) problems.push(`url ${hit.url} does not start with http`)
  if (hit.title.trim() === '') problems.push('empty title')
  if (/<[^>]+>/u.test(hit.snippet)) problems.push('snippet holds a tag')
  return problems.length === 0 ? undefined : problems.join(', ')
}

/** What a failed search says, whichever layer refused: read here, at the boundary, once. */
const FailureFacts = Schema.Struct({
  _tag: Schema.optionalKey(Schema.String),
  message: Schema.optionalKey(Schema.String),
  nextFreeAt: Schema.optionalKey(Schema.Int),
})
type FailureFacts = typeof FailureFacts.Type

const failedSearch = (error: SearchFailure): FailureFacts => Option.getOrElse(Schema.decodeUnknownOption(FailureFacts)(error), () => ({}))

/** What went wrong: a search failure keeps its own message, a kernel refusal its. */
const messageOf = (error: SearchFailure) => failedSearch(error).message ?? 'the search did not finish'

/** When the first paused index is free again, as `WebSearchUnavailable` carries it. */
const pausedAtOf = (error: SearchFailure) => {
  const facts = failedSearch(error)
  return facts._tag === 'WebSearchUnavailable' ? facts.nextFreeAt : undefined
}

/**
 * WT5: with no key and the default config, every free index answers one real query through the Node HTTP client, which
 * leaves gzip to the provider layer. All of them run at the same time, one request each, limit 3, never a retry.
 */
export const freeIndexesLive: Check = {
  id: 'web-tools/free-indexes',
  title: 'Each free index answers a real query without a key',
  cost: 'none',
  ledger: 'WT5',
  requires: {
    note: 'network access to the 14 free indexes (mwmbl, wikipedia, hackernews, wiby, openalex, crossref, arxiv, europepmc, doaj, huggingface, github, stackexchange, githubissues, npm)',
  },
  run: () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([
        webToolsPlugin({
          expose: false,
          dns: NodeDns.layer,
          pinnedHttp: lookup => layerNodeHttpOptions({ lookup }),
        }),
      ]).pipe(Effect.mapError(failure('the web-tools plugin did not load')))
      const providers = yield* kernel.invoke(webProviders, {}).pipe(Effect.mapError(failure('web.providers failed')))
      const free = providers.filter(provider => provider.free === true)
      if (free.length === 0)
        return yield* new CheckFailure({
          message: 'no free index is registered',
          hint: 'Free indexes are on by default under web-tools.freeIndexes; check the web-tools plugin.',
        })
      const entries = yield* Effect.forEach(
        free,
        provider =>
          Effect.gen(function* () {
            const { about, query } = queryFor(provider)
            const exit = yield* Effect.exit(kernel.invoke(webSearch, { query, provider: provider.id, limit: 3, about }).pipe(Effect.timeout('40 seconds')))
            if (Exit.isSuccess(exit)) {
              const result = exit.value
              if (result.results.length === 0) {
                const pause = result.paused.find(each => each.provider === provider.id)
                if (pause !== undefined) return { ok: false, line: `${provider.id}: paused until ${new Date(pause.until).toISOString()}` }
                return { ok: false, line: `${provider.id}: empty` }
              }
              const invalid = result.results.flatMap(hit => {
                const problem = invalidHitOf(hit)
                return problem === undefined ? [] : [`${hit.url}: ${problem}`]
              })
              if (invalid.length > 0) return { ok: false, line: `${provider.id}: failed: a hit is not normalized: ${invalid.join('; ')}` }
              const first = result.results[0]
              return {
                ok: true,
                line: `${provider.id}: ok ${result.results.length} hit(s) — ${first?.title ?? ''} — ${first?.url ?? ''}`,
              }
            }
            const reason = exit.cause.reasons.find(each => each._tag === 'Fail')
            if (reason === undefined || reason._tag !== 'Fail')
              return {
                ok: false,
                line: `${provider.id}: failed: ${Cause.pretty(exit.cause).split('\n')[0] ?? 'the search did not finish'}`,
              }
            const pausedAt = pausedAtOf(reason.error)
            if (pausedAt !== undefined) return { ok: false, line: `${provider.id}: paused until ${new Date(pausedAt).toISOString()}` }

            return { ok: false, line: `${provider.id}: failed: ${messageOf(reason.error)}` }
          }),
        { concurrency: 'unbounded' },
      )
      const lines = entries.map(entry => entry.line)
      const evidence = lines.join('\n')
      const notOk = entries.filter(entry => !entry.ok)
      if (notOk.length > 0)
        return yield* new CheckFailure({
          message: `${notOk.length} of ${entries.length} free indexes did not return valid hits:\n${lines.join('\n')}`,
          hint: 'Each line is one index. A paused one names when it is free again; `notre web providers` shows what is registered.',
          evidence,
        })

      return Checks.passed(`${entries.length} free indexes answered one real query each with normalized hits`, evidence)
    }),
}

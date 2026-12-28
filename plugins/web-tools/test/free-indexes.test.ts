import { layerNodeHttpOptions } from '@effect/platform-node/NodeHttpClient'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Exit } from 'effect'
import { FetchHttpClient } from 'effect/http'
import { TestClock } from 'effect/testing'
import type { SearchHit, WebSearchFailed } from '../src/contracts.ts'
import { type FreeIndex, type FreeIndexId, freeIndexes } from '../src/free-indexes.ts'
import { githubResetSeconds, indexEndpoints, indexSite } from './fixtures/indexes.ts'

const fixedNow = 1_798_412_400_000
const hour = 3_600_000
const maxPause = 7 * 24 * 60 * 60 * 1_000
const githubResetAt = githubResetSeconds * 1_000

const indexOf = (id: FreeIndexId): FreeIndex => {
  const found = freeIndexes.find(each => each.id === id)
  if (found === undefined) throw new Error(`no free index ${id}`)
  return found
}

const search = (id: FreeIndexId, endpoint: string, query = 'raft consensus', limit = 5) => indexOf(id).search({ query, limit, endpoint })

const failureOf = <A, E>(exit: Exit.Exit<A, E>) => {
  if (Exit.isSuccess(exit)) throw new Error(`expected a failure, got ${JSON.stringify(exit.value)}`)
  const error = exit.cause.reasons.find(reason => reason._tag === 'Fail')
  if (error === undefined || error._tag !== 'Fail') throw new Error('expected a typed failure')
  return error.error
}

const failedSearch = (id: FreeIndexId, endpoint: string, query = 'raft consensus') =>
  Effect.gen(function* () {
    const exit = yield* Effect.exit(search(id, endpoint, query))

    return failureOf<unknown, WebSearchFailed>(exit)
  })

const expectedHits = {
  mwmbl: [
    { title: 'Raft guide', url: 'https://example.org/raft-guide', snippet: 'A plain guide', publishedAt: null },
    {
      title: 'Raft A & &#99999999; notes',
      url: 'https://example.org/raft-notes',
      snippet: 'Consensus notes.',
      publishedAt: null,
    },
  ],
  wikipedia: [
    {
      title: 'Raft (algorithm)',
      url: 'https://en.wikipedia.org/wiki/Raft_(algorithm)',
      snippet: 'Raft is a consensus method.',
      publishedAt: '2026-01-02T03:04:05Z',
    },
    {
      title: 'Second page',
      url: 'https://en.wikipedia.org/wiki/Second_page',
      snippet: 'Another hit.',
      publishedAt: '2025-12-31T00:00:00Z',
    },
  ],
  hackernews: [
    {
      title: 'Raft notes',
      url: 'https://example.org/hn',
      snippet: 'A story about raft.',
      publishedAt: '2026-02-03T00:00:00Z',
    },
    {
      title: 'Ask HN: consensus',
      url: 'https://news.ycombinator.com/item?id=102',
      snippet: '',
      publishedAt: '2026-02-04T00:00:00Z',
    },
  ],
  wiby: [
    { title: 'Wiby One', url: 'https://example.org/wiby-one', snippet: 'A small site.', publishedAt: null },
    {
      title: 'Wiby Two',
      url: 'https://example.org/wiby-two',
      snippet: 'Only description.',
      publishedAt: null,
    },
  ],
  openalex: [
    {
      title: 'Raft at scale',
      url: 'https://doi.org/10.1000/example1',
      snippet: 'Raft keeps logs consistent',
      publishedAt: '2026-03-04',
    },
    { title: 'Second work', url: 'https://openalex.org/W2', snippet: '', publishedAt: '2025-01-01' },
  ],
  crossref: [
    {
      title: 'Crossref work',
      url: 'https://doi.org/10.1000/cr1',
      snippet: 'An abstract.',
      publishedAt: '2026-04-05',
    },
    {
      title: 'Second work',
      url: 'https://doi.org/10.1000/cr2',
      snippet: '',
      publishedAt: '2025',
    },
  ],
  arxiv: [
    {
      title: 'Raft in practice',
      url: 'https://arxiv.org/abs/2601.00001',
      snippet: 'Line one. Line two.',
      publishedAt: '2026-01-01T00:00:00Z',
    },
    {
      title: 'Undated paper',
      url: 'https://arxiv.org/abs/2601.00002',
      snippet: '',
      publishedAt: null,
    },
  ],
  europepmc: [
    {
      title: 'Europe PMC work',
      url: 'https://europepmc.org/article/MED/9001',
      snippet: 'A plain abstract.',
      publishedAt: '2026',
    },
    { title: 'Preprint work', url: 'https://europepmc.org/article/PPR/9002', snippet: '', publishedAt: null },
  ],
  doaj: [
    {
      title: 'DOAJ article',
      url: 'https://journal.example/article.pdf',
      snippet: 'Open access abstract.',
      publishedAt: '2026',
    },
    {
      title: 'DOAJ doi only',
      url: 'https://doi.org/10.1000/doaj2',
      snippet: '',
      publishedAt: '2025',
    },
  ],
  huggingface: [
    {
      title: 'example-org/tiny-model',
      url: 'https://huggingface.co/example-org/tiny-model',
      snippet: 'text-generation · 1234 downloads · 56 likes',
      publishedAt: '2026-07-08T00:00:00Z',
    },
    {
      title: 'example-org/other-model',
      url: 'https://huggingface.co/example-org/other-model',
      snippet: '',
      publishedAt: null,
    },
  ],
  github: [
    {
      title: 'example-org/raft-demo',
      url: 'https://github.com/example-org/raft-demo',
      snippet: 'A small consensus demo',
      publishedAt: '2026-05-06T07:08:09Z',
    },
    {
      title: 'example-org/second',
      url: 'https://github.com/example-org/second',
      snippet: '',
      publishedAt: null,
    },
  ],
  stackexchange: [
    {
      title: 'How to debug Raft?',
      url: 'https://stackoverflow.com/questions/1/how-to-debug-raft',
      snippet: 'An excerpt.',
      publishedAt: '2026-01-01T00:00:00.000Z',
    },
    {
      title: 'Second question',
      url: 'https://stackoverflow.com/questions/2/second',
      snippet: '',
      publishedAt: '2026-01-01T00:00:01.000Z',
    },
  ],
  npm: [
    {
      title: 'raft-demo',
      url: 'https://www.npmjs.com/package/raft-demo',
      snippet: 'A tiny raft package',
      publishedAt: '2026-06-07T00:00:00Z',
    },
    {
      title: 'second-pkg',
      url: 'https://www.npmjs.com/package/second-pkg',
      snippet: '',
      publishedAt: null,
    },
  ],
} satisfies Record<FreeIndexId, ReadonlyArray<SearchHit>>

describe('free indexes', () => {
  it.effect('answers each index in its own shape with the exact hits, path, query and client headers', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(fixedNow)
      const server = yield* indexSite
      const endpoints = indexEndpoints(server.baseUrl)
      const query = 'raft consensus'
      const calls: ReadonlyArray<{
        readonly id: FreeIndexId
        readonly path: string
        readonly params: Readonly<Record<string, string>>
      }> = [
        { id: 'mwmbl', path: '/mwmbl/api/v1/search/', params: { s: query } },
        {
          id: 'wikipedia',
          path: '/wikipedia/w/api.php',
          params: {
            action: 'query',
            list: 'search',
            srsearch: query,
            srlimit: '5',
            format: 'json',
            formatversion: '2',
          },
        },
        {
          id: 'hackernews',
          path: '/hn/api/v1/search',
          params: { query, hitsPerPage: '5', tags: 'story' },
        },
        { id: 'wiby', path: '/wiby/json/', params: { q: query } },
        {
          id: 'openalex',
          path: '/openalex/works',
          params: {
            search: query,
            per_page: '5',
            select: 'id,doi,title,publication_date,abstract_inverted_index',
          },
        },
        {
          id: 'crossref',
          path: '/crossref/works',
          params: { query, rows: '5', select: 'title,DOI,URL,abstract,published' },
        },
        {
          id: 'arxiv',
          path: '/arxiv/api/query',
          params: { search_query: 'all:raft AND all:consensus', max_results: '5' },
        },
        {
          id: 'europepmc',
          path: '/europepmc/rest/search',
          params: { query, format: 'json', pageSize: '5', resultType: 'core' },
        },
        {
          id: 'doaj',
          path: `/doaj/api/search/articles/${encodeURIComponent(query)}`,
          params: { pageSize: '5' },
        },
        { id: 'huggingface', path: '/hf/api/models', params: { search: query, limit: '5' } },
        { id: 'github', path: '/github/search/repositories', params: { q: query, per_page: '5' } },
        {
          id: 'stackexchange',
          path: '/stackexchange/2.3/search/advanced',
          params: { q: query, site: 'stackoverflow', pagesize: '5' },
        },
        { id: 'npm', path: '/npm/-/v1/search', params: { text: query, size: '5' } },
      ]

      for (const call of calls) {
        const answer = yield* search(call.id, endpoints[call.id], query)
        assert.deepStrictEqual(answer.hits, expectedHits[call.id], call.id)
        assert.isUndefined(answer.pausedUntil, `${call.id} pauses nothing on a plain answer`)
        const request = server.requests.at(-1)
        assert.isDefined(request, call.id)
        assert.strictEqual(request.path, call.path, call.id)
        const sent = new URL(`http://fixture${request.query}`)
        for (const [name, value] of Object.entries(call.params)) {
          assert.strictEqual(sent.searchParams.get(name), value, `${call.id} ${name}`)
        }
      }

      assert.lengthOf(server.requests, calls.length)
      for (const request of server.requests) {
        assert.strictEqual(request.headers['user-agent'], 'websearch-client/1.0', request.path)
        const where = `${request.path}${request.query}`
        assert.notInclude(where, '@', `URL ${where}`)
        for (const [name, value] of Object.entries(request.headers)) {
          assert.notInclude(`${name}: ${value}`, '@', `${request.path} header ${name}`)
        }
        assert.isUndefined(request.headers.b3, request.path)
        assert.isUndefined(request.headers.traceparent, request.path)
      }
    }).pipe(Effect.provide(FetchHttpClient.layer), Effect.scoped),
  )

  it.effect('turns 429, 403, 503 and body throttle signals into an exact retryAt under a fixed clock', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(fixedNow)
      const server = yield* indexSite
      const base = server.baseUrl

      const seconds = yield* failedSearch('mwmbl', `${base}/special/mwmbl-429`)
      assert.strictEqual(seconds._tag, 'WebSearchFailed')
      assert.strictEqual(seconds.retryAt, fixedNow + 30_000)

      const date = yield* failedSearch('mwmbl', `${base}/special/mwmbl-429-date`)
      assert.strictEqual(date.retryAt, Date.parse('2026-12-27T23:32:34.000Z'))

      const bare = yield* failedSearch('mwmbl', `${base}/special/mwmbl-429-bare`)
      assert.strictEqual(bare.retryAt, fixedNow + 60_000)

      const forbidden = yield* failedSearch('mwmbl', `${base}/special/mwmbl-403`)
      assert.strictEqual(forbidden._tag, 'WebSearchFailed')
      assert.strictEqual(forbidden.retryAt, fixedNow + hour)
      assert.notInclude(forbidden.message, 'credentials')

      const unavailable = yield* failedSearch('arxiv', `${base}/special/arxiv-503`)
      assert.strictEqual(unavailable._tag, 'WebSearchFailed')
      assert.strictEqual(unavailable.retryAt, fixedNow + 60_000)

      const wikipedia = yield* failedSearch('wikipedia', `${base}/special/wikipedia-ratelimited`)
      assert.strictEqual(wikipedia._tag, 'WebSearchFailed')
      assert.strictEqual(wikipedia.retryAt, fixedNow + 45_000)

      const stackexchange = yield* failedSearch('stackexchange', `${base}/special/stackexchange-throttle`)
      assert.strictEqual(stackexchange._tag, 'WebSearchFailed')
      assert.strictEqual(stackexchange.retryAt, fixedNow + 12_000)
    }).pipe(Effect.provide(FetchHttpClient.layer), Effect.scoped),
  )

  it.effect('reads header and body pause timers and keeps the hits of the answer that used the last request', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(fixedNow)
      const server = yield* indexSite
      const base = server.baseUrl

      const openAlexRefused = yield* failedSearch('openalex', `${base}/special/openalex-429`)
      assert.strictEqual(openAlexRefused._tag, 'WebSearchFailed')
      assert.strictEqual(openAlexRefused.retryAt, fixedNow + 55_000)

      const openAlexLast = yield* search('openalex', `${base}/special/openalex-last`)
      assert.deepStrictEqual(openAlexLast.hits, expectedHits.openalex)
      assert.strictEqual(openAlexLast.pausedUntil, fixedNow + 55_000)

      const hfRefused = yield* failedSearch('huggingface', `${base}/special/hf-403`)
      assert.strictEqual(hfRefused._tag, 'WebSearchFailed')
      assert.strictEqual(hfRefused.retryAt, fixedNow + 33_000)

      const hfLast = yield* search('huggingface', `${base}/special/hf-last`)
      assert.deepStrictEqual(hfLast.hits, expectedHits.huggingface)
      assert.strictEqual(hfLast.pausedUntil, fixedNow + 77_000)

      const githubRefused = yield* failedSearch('github', `${base}/special/github-403`)
      assert.strictEqual(githubRefused._tag, 'WebSearchFailed')
      assert.strictEqual(githubRefused.retryAt, githubResetAt)

      const githubLast = yield* search('github', `${base}/special/github-last`)
      assert.deepStrictEqual(githubLast.hits, expectedHits.github)
      assert.strictEqual(githubLast.pausedUntil, githubResetAt)

      const backoff = yield* search('stackexchange', `${base}/special/stackexchange-backoff`)
      assert.deepStrictEqual(backoff.hits, expectedHits.stackexchange)
      assert.strictEqual(backoff.pausedUntil, fixedNow + 5_000)

      const quota = yield* search('stackexchange', `${base}/special/stackexchange-quota`)
      assert.deepStrictEqual(quota.hits, expectedHits.stackexchange)
      assert.strictEqual(quota.pausedUntil, githubResetAt)
    }).pipe(Effect.provide(FetchHttpClient.layer), Effect.scoped),
  )

  it.effect('unpacks a gzipped Stack Exchange answer through FetchHttpClient and the Node HTTP client', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(fixedNow)
      const server = yield* indexSite
      const endpoint = `${server.baseUrl}/special/stackexchange-gzip`
      const viaFetch = yield* search('stackexchange', endpoint)
      assert.deepStrictEqual(viaFetch.hits, expectedHits.stackexchange)
      const viaNode = yield* search('stackexchange', endpoint).pipe(Effect.provide(layerNodeHttpOptions({})))
      assert.deepStrictEqual(viaNode.hits, expectedHits.stackexchange)
    }).pipe(Effect.provide(FetchHttpClient.layer), Effect.scoped),
  )

  it.effect('a gzip body that cannot be unpacked is a clear WebSearchFailed, not a defect', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(fixedNow)
      const server = yield* indexSite
      const broken = yield* search('stackexchange', `${server.baseUrl}/special/stackexchange-gzip-broken`).pipe(
        Effect.provide(layerNodeHttpOptions({})),
        Effect.exit,
      )
      const error = failureOf<unknown, WebSearchFailed>(broken)
      assert.strictEqual(error._tag, 'WebSearchFailed')
      assert.strictEqual(error.message, 'stackexchange returned an unexpected response: TypeError')
      assert.include(error.hint, 'changed its API')
    }).pipe(Effect.provide(FetchHttpClient.layer), Effect.scoped),
  )

  it.effect('rounds a fractional reset up and caps a wild reset at seven days for retryAt and pausedUntil', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(fixedNow)
      const server = yield* indexSite
      const base = server.baseUrl

      const fractionalRefused = yield* failedSearch('openalex', `${base}/special/openalex-fractional`)
      assert.strictEqual(fractionalRefused._tag, 'WebSearchFailed')
      assert.strictEqual(fractionalRefused.retryAt, fixedNow + 12_501)

      const fractionalLast = yield* search('openalex', `${base}/special/openalex-last-fractional`)
      assert.deepStrictEqual(fractionalLast.hits, expectedHits.openalex)
      assert.strictEqual(fractionalLast.pausedUntil, fixedNow + 12_501)

      const hugeRefused = yield* failedSearch('openalex', `${base}/special/openalex-huge`)
      assert.strictEqual(hugeRefused._tag, 'WebSearchFailed')
      assert.strictEqual(hugeRefused.retryAt, fixedNow + maxPause)

      const hugeLast = yield* search('openalex', `${base}/special/openalex-last-huge`)
      assert.deepStrictEqual(hugeLast.hits, expectedHits.openalex)
      assert.strictEqual(hugeLast.pausedUntil, fixedNow + maxPause)

      const hugeRetryAfter = yield* failedSearch('mwmbl', `${base}/special/mwmbl-429-huge`)
      assert.strictEqual(hugeRetryAfter.retryAt, fixedNow + maxPause)
    }).pipe(Effect.provide(FetchHttpClient.layer), Effect.scoped),
  )

  it.effect('sends plain words to arXiv, Europe PMC, DOAJ and OpenAlex when the query holds punctuation and operators', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(fixedNow)
      const server = yield* indexSite
      const endpoints = indexEndpoints(server.baseUrl)
      const query = 'what is "a:b" (c) AND d?'
      const plain = 'what is a b c d'

      yield* search('arxiv', endpoints.arxiv, query)
      yield* search('europepmc', endpoints.europepmc, query)
      yield* search('doaj', endpoints.doaj, query)
      yield* search('openalex', endpoints.openalex, query)

      const paramsOf = (path: string, name: string) => {
        const request = server.requests.find(each => each.path === path)
        if (request === undefined) throw new Error(`no request for ${path}`)
        return new URL(`http://fixture${request.query}`).searchParams.get(name)
      }
      assert.strictEqual(paramsOf('/arxiv/api/query', 'search_query'), 'all:what AND all:is AND all:a AND all:b AND all:c AND all:d')
      assert.strictEqual(paramsOf('/europepmc/rest/search', 'query'), plain)
      assert.strictEqual(paramsOf('/openalex/works', 'search'), plain)
      const doajRequest = server.requests.find(each => each.path.startsWith('/doaj/api/search/articles/'))
      assert.isDefined(doajRequest)
      assert.strictEqual(doajRequest.path, `/doaj/api/search/articles/${encodeURIComponent(plain)}`)
    }).pipe(Effect.provide(FetchHttpClient.layer), Effect.scoped),
  )

  it.effect('an unexpected body is a clear WebSearchFailed, not a defect', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(fixedNow)
      const server = yield* indexSite
      const base = server.baseUrl

      const json = yield* failedSearch('mwmbl', `${base}/special/mwmbl-bad`)
      assert.strictEqual(json._tag, 'WebSearchFailed')
      assert.strictEqual(json.message, 'mwmbl returned an unexpected response')
      assert.include(json.hint, 'changed its API')

      const xml = yield* failedSearch('arxiv', `${base}/special/arxiv-bad`)
      assert.strictEqual(xml._tag, 'WebSearchFailed')
      assert.strictEqual(xml.message, 'arxiv returned an unexpected response')
      assert.include(xml.hint, 'changed its API')
    }).pipe(Effect.provide(FetchHttpClient.layer), Effect.scoped),
  )

  it.effect('keeps an arXiv entry without a date at null instead of using the whole entry text', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(fixedNow)
      const server = yield* indexSite
      const answer = yield* search('arxiv', indexEndpoints(server.baseUrl).arxiv)
      assert.deepStrictEqual(answer.hits[1], expectedHits.arxiv[1])
      assert.isNull(answer.hits[1]?.publishedAt)
      assert.strictEqual(answer.hits[1]?.snippet, '')
    }).pipe(Effect.provide(FetchHttpClient.layer), Effect.scoped),
  )

  it.effect('encodes ? and # in a Wikipedia title and keeps /, :, ( and ) readable', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(fixedNow)
      const server = yield* indexSite
      const answer = yield* search('wikipedia', `${server.baseUrl}/special/wikipedia-titles`)
      assert.deepStrictEqual(
        answer.hits.map(hit => hit.url),
        ['https://en.wikipedia.org/wiki/What_is_AC/DC:_live%3F_(FAQ)', 'https://en.wikipedia.org/wiki/C%23_(language)'],
      )
    }).pipe(Effect.provide(FetchHttpClient.layer), Effect.scoped),
  )

  it.effect('accepts a capital X in a numeric entity and leaves an out-of-range entity as text without a defect', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(fixedNow)
      const server = yield* indexSite
      const answer = yield* search('mwmbl', indexEndpoints(server.baseUrl).mwmbl)
      assert.strictEqual(answer.hits[1]?.title, 'Raft A & &#99999999; notes')
      assert.strictEqual(answer.hits[1]?.snippet, 'Consensus notes.')
    }).pipe(Effect.provide(FetchHttpClient.layer), Effect.scoped),
  )
})

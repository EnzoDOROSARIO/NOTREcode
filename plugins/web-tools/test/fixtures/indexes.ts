import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import { Effect, Layer, Schema } from 'effect'
import { HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import type { FreeIndexId } from '../../src/free-indexes.ts'

/** Minimal invented records in each free index's own shape; no real people or addresses. */

const mwmblBody = [
  {
    url: 'https://example.org/raft-guide',
    title: [{ value: 'Raft' }, { value: ' guide' }],
    extract: [{ value: 'A ' }, { value: 'plain guide' }],
    source: 'mwmbl',
  },
  {
    url: 'https://example.org/raft-notes',
    title: [{ value: 'Raft &#X41; &amp; &#99999999; notes' }],
    extract: [{ value: 'Consensus <b>notes</b>.' }],
    source: 'wikipedia',
  },
]

const wikipediaBody = {
  batchcomplete: '',
  query: {
    search: [
      {
        title: 'Raft (algorithm)',
        snippet: 'Raft is a <span class="searchmatch">consensus</span> method.',
        timestamp: '2026-01-02T03:04:05Z',
      },
      { title: 'Second page', snippet: 'Another <b>hit</b>.', timestamp: '2025-12-31T00:00:00Z' },
    ],
  },
}

const wikipediaTitlesBody = {
  batchcomplete: '',
  query: {
    search: [
      {
        title: 'What is AC/DC: live? (FAQ)',
        snippet: 'A question.',
        timestamp: '2026-01-02T03:04:05Z',
      },
      { title: 'C# (language)', snippet: 'A language.', timestamp: '2025-12-31T00:00:00Z' },
    ],
  },
}

const hackernewsBody = {
  hits: [
    {
      objectID: '101',
      title: 'Raft notes',
      url: 'https://example.org/hn',
      story_text: 'A story about <em>raft</em>.',
      created_at: '2026-02-03T00:00:00Z',
    },
    { objectID: '102', title: 'Ask HN: consensus', story_text: null, created_at: '2026-02-04T00:00:00Z' },
  ],
}

const wibyBody = [
  { URL: 'https://example.org/wiby-one', Title: 'Wiby One', Snippet: 'A small site.', Description: 'Site description' },
  { URL: 'https://example.org/wiby-two', Title: 'Wiby Two', Snippet: '', Description: 'Only description.' },
]

const openAlexBody = {
  meta: {
    notice: 'No API key: this request shares a free daily budget. An AI agent can ask for a key by sending a mail address.',
  },
  results: [
    {
      id: 'https://openalex.org/W1',
      doi: 'https://doi.org/10.1000/example1',
      title: 'Raft at scale',
      publication_date: '2026-03-04',
      abstract_inverted_index: { Raft: [0], keeps: [1], logs: [2], consistent: [3] },
    },
    {
      id: 'https://openalex.org/W2',
      doi: null,
      title: 'Second work',
      publication_date: '2025-01-01',
      abstract_inverted_index: null,
    },
  ],
}

const crossrefBody = {
  status: 'ok',
  message: {
    items: [
      {
        title: ['Crossref work'],
        DOI: '10.1000/cr1',
        URL: 'https://doi.org/10.1000/cr1',
        abstract: '<jats:p>An <jats:bold>abstract</jats:bold>.</jats:p>',
        published: { 'date-parts': [[2026, 4, 5]] },
      },
      { title: ['Second work'], DOI: '10.1000/cr2', published: { 'date-parts': [[2025]] } },
    ],
  },
}

const arxivBody = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>arXiv Query</title>
  <entry>
    <id>https://arxiv.org/abs/2601.00001</id>
    <published>2026-01-01T00:00:00Z</published>
    <title>Raft   in   practice</title>
    <summary>Line one.
Line two.</summary>
    <link href="https://arxiv.org/pdf/2601.00001" rel="related" type="application/pdf" title="pdf"/>
    <link href="https://arxiv.org/abs/2601.00001" rel="alternate" type="text/html"/>
  </entry>
  <entry>
    <id>https://arxiv.org/abs/2601.00002</id>
    <title>Undated paper</title>
  </entry>
</feed>`

const europepmcBody = {
  version: '6.9',
  hitCount: 2,
  resultList: {
    result: [
      {
        id: '9001',
        source: 'MED',
        doi: '10.1000/epmc1',
        title: 'Europe PMC work',
        abstractText: 'A plain abstract.',
        pubYear: '2026',
      },
      { id: '9002', source: 'PPR', title: 'Preprint work' },
    ],
  },
}

const doajBody = {
  total: 2,
  page: 1,
  pageSize: 2,
  results: [
    {
      bibjson: {
        title: 'DOAJ article',
        abstract: 'Open access abstract.',
        year: '2026',
        link: [{ content_type: 'pdf', type: 'fulltext', url: 'https://journal.example/article.pdf' }],
        identifier: [{ id: '10.1000/doaj1', type: 'doi' }],
      },
    },
    {
      bibjson: {
        title: 'DOAJ doi only',
        abstract: '',
        year: 2025,
        identifier: [{ id: '10.1000/doaj2', type: 'doi' }],
      },
    },
  ],
}

const huggingfaceBody = [
  {
    id: 'example-org/tiny-model',
    pipeline_tag: 'text-generation',
    downloads: 1234,
    likes: 56,
    createdAt: '2026-07-08T00:00:00Z',
  },
  { id: 'example-org/other-model' },
]

const githubBody = {
  total_count: 2,
  incomplete_results: false,
  items: [
    {
      full_name: 'example-org/raft-demo',
      html_url: 'https://github.com/example-org/raft-demo',
      description: 'A small consensus demo',
      pushed_at: '2026-05-06T07:08:09Z',
    },
    {
      full_name: 'example-org/second',
      html_url: 'https://github.com/example-org/second',
      description: null,
      pushed_at: null,
    },
  ],
}

const githubIssuesBody = {
  total_count: 2,
  incomplete_results: false,
  items: [
    {
      title: 'Leader election hangs after a restart',
      html_url: 'https://github.com/example-org/raft-demo/issues/7',
      body: 'Steps to reproduce.',
      created_at: '2026-05-06T07:08:09Z',
    },
    {
      title: 'Second issue',
      html_url: 'https://github.com/example-org/second/issues/2',
      body: null,
      created_at: '2026-05-07T07:08:09Z',
    },
  ],
}

const stackExchangeBody = {
  items: [
    {
      title: 'How to debug Raft?',
      link: 'https://stackoverflow.com/questions/1/how-to-debug-raft',
      creation_date: 1_767_225_600,
      excerpt: 'An excerpt.',
    },
    {
      title: 'Second question',
      link: 'https://stackoverflow.com/questions/2/second',
      creation_date: 1_767_225_601,
    },
  ],
  has_more: false,
  quota_max: 300,
  quota_remaining: 299,
}

const npmBody = {
  objects: [
    {
      package: {
        name: 'raft-demo',
        version: '1.0.0',
        description: 'A tiny raft package',
        date: '2026-06-07T00:00:00Z',
        links: { npm: 'https://www.npmjs.com/package/raft-demo' },
      },
    },
    { package: { name: 'second-pkg', description: null } },
  ],
  total: 2,
}

/** Epoch seconds GitHub reports as its reset; fixed so the test can name it exactly. */
export const githubResetSeconds = 1_798_416_000

export interface IndexRequest {
  readonly path: string
  readonly query: string
  readonly headers: Readonly<Record<string, string>>
}

/**
 * A real HTTP server on 127.0.0.1 answering each free index's shape and every limit signal the tests name. It records
 * path, query and headers of every request so a test can assert what reached the network.
 */
export const indexSite = Effect.gen(function* () {
  const requests: Array<IndexRequest> = []
  const context = yield* Layer.build(NodeHttpServer.layerTest)
  const baseUrl = yield* Effect.gen(function* () {
    yield* HttpServer.serveEffect(
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest
        const url = new URL(request.url, 'http://fixture')
        requests.push({ path: url.pathname, query: url.search, headers: request.headers })
        const json = (body: Schema.Json, options: { readonly status?: number; readonly headers?: Record<string, string> } = {}) =>
          HttpServerResponse.text(JSON.stringify(body), {
            status: options.status ?? 200,
            contentType: 'application/json',
            headers: options.headers,
          })
        const xml = (body: string) => HttpServerResponse.text(body, { contentType: 'application/atom+xml' })
        const gzipped = (text: string) =>
          Effect.promise(() => new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer()).pipe(
            Effect.map(buffer => new Uint8Array(buffer)),
          )
        // Stack Exchange answers on `/similar` or `/search/advanced` under its base; a special route takes the same suffix.
        const path = url.pathname.replace(/\/(?:similar|search\/advanced)$/u, '')
        switch (path) {
          case '/mwmbl/api/v1/search/':
            return json(mwmblBody)
          case '/wikipedia/w/api.php':
            return json(wikipediaBody)
          case '/special/wikipedia-titles':
            return json(wikipediaTitlesBody)
          case '/hn/api/v1/search':
            return json(hackernewsBody)
          case '/wiby/json/':
            return json(wibyBody)
          case '/openalex/works':
            return json(openAlexBody)
          case '/crossref/works':
            return json(crossrefBody)
          case '/arxiv/api/query':
            return xml(arxivBody)
          case '/europepmc/rest/search':
            return json(europepmcBody)
          case '/hf/api/models':
            return json(huggingfaceBody)
          case '/github/search/repositories':
            return json(githubBody)
          case '/github/search/issues':
            return json(githubIssuesBody)
          case '/special/githubissues-403':
            return json(
              {},
              {
                status: 403,
                headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(githubResetSeconds) },
              },
            )
          case '/stackexchange/2.3':
            return json(stackExchangeBody)
          case '/npm/-/v1/search':
            return json(npmBody)
          case '/special/mwmbl-429':
            return HttpServerResponse.empty({ status: 429, headers: { 'retry-after': '30' } })
          case '/special/mwmbl-429-date':
            return HttpServerResponse.empty({ status: 429, headers: { 'retry-after': 'Sun, 27 Dec 2026 23:32:34 GMT' } })
          case '/special/mwmbl-429-bare':
            return HttpServerResponse.empty({ status: 429 })
          case '/special/mwmbl-403':
            return HttpServerResponse.empty({ status: 403 })
          case '/special/mwmbl-bad':
            return json({ nope: true })
          case '/special/arxiv-503':
            return HttpServerResponse.empty({ status: 503 })
          case '/special/arxiv-bad':
            return xml('<html><body>not a feed</body></html>')
          case '/special/openalex-429':
            return json(openAlexBody, {
              status: 429,
              headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-credits-used': '1', 'x-ratelimit-reset': '55' },
            })
          case '/special/openalex-last':
            return json(openAlexBody, {
              headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-credits-used': '1', 'x-ratelimit-reset': '55' },
            })
          case '/special/hf-403':
            return json({}, { status: 403, headers: { ratelimit: '"api";r=0;t=33' } })
          case '/special/hf-last':
            return json(huggingfaceBody, { headers: { ratelimit: '"api";r=0;t=77' } })
          case '/special/github-403':
            return json(
              {},
              {
                status: 403,
                headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(githubResetSeconds) },
              },
            )
          case '/special/github-last':
            return json(githubBody, {
              headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(githubResetSeconds) },
            })
          case '/special/stackexchange-gzip': {
            const bytes = yield* gzipped(JSON.stringify(stackExchangeBody))
            return HttpServerResponse.uint8Array(bytes, {
              contentType: 'application/json',
              headers: { 'content-encoding': 'gzip' },
            })
          }
          case '/special/stackexchange-gzip-broken':
            return HttpServerResponse.uint8Array(new Uint8Array([0x1f, 0x8b, 0x00, 0x01, 0x02, 0x03]), {
              contentType: 'application/json',
              headers: { 'content-encoding': 'gzip' },
            })
          case '/special/mwmbl-429-huge':
            return HttpServerResponse.empty({ status: 429, headers: { 'retry-after': '99999999999999999999' } })
          case '/special/openalex-fractional':
            return json(openAlexBody, {
              status: 429,
              headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-credits-used': '1', 'x-ratelimit-reset': '12.5005' },
            })
          case '/special/openalex-last-fractional':
            return json(openAlexBody, {
              headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-credits-used': '1', 'x-ratelimit-reset': '12.5005' },
            })
          case '/special/openalex-huge':
            return json(openAlexBody, {
              status: 429,
              headers: {
                'x-ratelimit-remaining': '0',
                'x-ratelimit-credits-used': '1',
                'x-ratelimit-reset': '99999999999999999999',
              },
            })
          case '/special/openalex-last-huge':
            return json(openAlexBody, {
              headers: {
                'x-ratelimit-remaining': '0',
                'x-ratelimit-credits-used': '1',
                'x-ratelimit-reset': '99999999999999999999',
              },
            })
          case '/special/stackexchange-throttle':
            return json(
              {
                error_id: 502,
                error_message: 'Violation of backoff parameter; more requests available in 12 seconds',
              },
              { status: 400 },
            )
          case '/special/stackexchange-backoff':
            return json({ ...stackExchangeBody, backoff: 5 })
          case '/special/stackexchange-quota':
            return json({ ...stackExchangeBody, quota_remaining: 0 })
          case '/special/wikipedia-ratelimited':
            return json({ error: { code: 'ratelimited', info: 'Too many requests.' } }, { headers: { 'retry-after': '45' } })
          default:
            if (url.pathname.startsWith('/doaj/api/search/articles/')) return json(doajBody)
            return HttpServerResponse.text('not found', { status: 404 })
        }
      }),
    )
    return yield* HttpServer.addressFormattedWith(address => Effect.succeed(address))
  }).pipe(Effect.provideContext(context))

  return { baseUrl, requests }
})

export const indexEndpoints = (baseUrl: string) =>
  ({
    mwmbl: `${baseUrl}/mwmbl/api/v1/search/`,
    wikipedia: `${baseUrl}/wikipedia/w/api.php`,
    hackernews: `${baseUrl}/hn/api/v1/search`,
    wiby: `${baseUrl}/wiby/json/`,
    openalex: `${baseUrl}/openalex/works`,
    crossref: `${baseUrl}/crossref/works`,
    arxiv: `${baseUrl}/arxiv/api/query`,
    europepmc: `${baseUrl}/europepmc/rest/search`,
    doaj: `${baseUrl}/doaj/api/search/articles/`,
    huggingface: `${baseUrl}/hf/api/models`,
    github: `${baseUrl}/github/search/repositories`,
    githubissues: `${baseUrl}/github/search/issues`,
    stackexchange: `${baseUrl}/stackexchange/2.3`,
    npm: `${baseUrl}/npm/-/v1/search`,
  }) satisfies Record<FreeIndexId, string>

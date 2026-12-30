import { Clock, Effect, Option, Schema } from 'effect'
import { HttpClient, HttpClientRequest } from 'effect/http'
import type { ProviderLimits, SearchHit, SearchKind, WebSearchFailed } from './contracts.ts'
import { call, callText, ProviderResults, websearchUserAgent } from './provider-call.ts'

/**
 * The free indexes: no key, on by default, tried after any keyed provider. Each answer is decoded with its own
 * schema, and the query is made plain words where an index reads its own syntax (`:`, quotes, brackets, AND/OR).
 */

export const FreeIndexId = Schema.Literals([
  'mwmbl',
  'wikipedia',
  'hackernews',
  'wiby',
  'openalex',
  'crossref',
  'arxiv',
  'europepmc',
  'doaj',
  'huggingface',
  'github',
  'stackexchange',
  'githubissues',
  'npm',
])
export type FreeIndexId = typeof FreeIndexId.Type

interface FreeIndexInput {
  readonly query: string
  readonly limit: number
  readonly endpoint?: string | undefined
}

interface FreeIndexOutput {
  readonly hits: ReadonlyArray<SearchHit>
  readonly pausedUntil?: number
}

export interface FreeIndex {
  readonly id: FreeIndexId
  readonly name: string
  readonly kinds: ReadonlyArray<SearchKind>
  readonly limits: ProviderLimits
  readonly search: (input: FreeIndexInput) => Effect.Effect<FreeIndexOutput, WebSearchFailed, HttpClient.HttpClient>
}

const headerValue = (headers: Readonly<Record<string, string>>, name: string) => {
  const raw = headers[name]
  if (raw === undefined || raw.trim() === '') return undefined
  const value = Number(raw)
  return Number.isFinite(value) ? value : undefined
}

const requestOf = (url: string, params: Readonly<Record<string, string>>, accept = 'application/json') =>
  HttpClientRequest.get(url).pipe(HttpClientRequest.setUrlParams(params), HttpClientRequest.setHeaders({ accept, 'user-agent': websearchUserAgent }))

const output = (hits: ReadonlyArray<SearchHit>, limit: number, pausedUntil?: number): FreeIndexOutput => {
  const results = ProviderResults.dedupe(hits, limit)
  return pausedUntil === undefined ? { hits: results } : { hits: results, pausedUntil }
}

const plainWords = (query: string) => query.split(/[^\p{L}\p{N}]+/u).filter(word => word !== '' && !/^(?:and|or|not)$/iu.test(word))

/** Common English filler, compared in lower case. Single letters stay out of it: `c` and `r` are languages. */
const fillerWords = new Set(
  (
    'a an the of in on at to for from by with without is are was were be been do does did can could should would will how what why when ' +
    'where which who whose that this these those it its as into than then there their they you your i my me we our us if so about ' +
    'between vs versus using use used best way get make any some have has had s t d m ll re ve don doesn isn'
  ).split(' '),
)

/** The plain words without filler; the plain words themselves when nothing else is left. */
const meaningfulWords = (query: string) => {
  const words = plainWords(query)
  const meaningful = words.filter(word => !fillerWords.has(word.toLowerCase()))
  return meaningful.length === 0 ? words : meaningful
}

/** As many leading whole words as fit in `max` characters, joined by spaces; a first word longer than that is cut to it. */
const wordsWithin = (words: ReadonlyArray<string>, max: number) => {
  const kept: Array<string> = []
  let length = 0
  for (const word of words) {
    const next = length === 0 ? word.length : length + 1 + word.length
    if (next > max) break
    kept.push(word)
    length = next
  }
  return kept.length === 0 ? (words[0] ?? '').slice(0, max) : kept.join(' ')
}

const nextUtcMidnight = (now: number) => Math.floor(now / 86_400_000) * 86_400_000 + 86_400_000

// Mwmbl

const MwmblResponse = Schema.Array(
  Schema.Struct({
    url: Schema.String,
    title: Schema.optionalKey(Schema.Array(Schema.Struct({ value: Schema.String }))),
    extract: Schema.optionalKey(Schema.Array(Schema.Struct({ value: Schema.String }))),
  }),
)

const joined = (parts: ReadonlyArray<{ readonly value: string }> | undefined) => (parts ?? []).map(part => part.value).join('')

const mwmbl: FreeIndex = {
  id: 'mwmbl',
  name: 'Mwmbl',
  kinds: ['web'],
  limits: { window: { requests: 30, seconds: 60 }, serial: true },
  search: ({ query, limit, endpoint }) =>
    Effect.gen(function* () {
      const request = requestOf(endpoint ?? 'https://mwmbl.org/api/v1/search/', { s: query })
      const { value } = yield* call({ provider: 'mwmbl', request, schema: MwmblResponse, free: true })

      return output(
        value.map(each => ProviderResults.hit({ title: joined(each.title), url: each.url, snippet: joined(each.extract) })),
        limit,
      )
    }),
}

// Wikipedia

const WikipediaResponse = Schema.Struct({
  query: Schema.optionalKey(
    Schema.Struct({
      search: Schema.Array(
        Schema.Struct({
          title: Schema.String,
          snippet: Schema.optionalKey(Schema.NullOr(Schema.String)),
          timestamp: Schema.optionalKey(Schema.NullOr(Schema.String)),
        }),
      ),
    }),
  ),
  error: Schema.optionalKey(Schema.Struct({ code: Schema.optionalKey(Schema.String), info: Schema.optionalKey(Schema.String) })),
})

const WikipediaError = Schema.Struct({
  error: Schema.optionalKey(Schema.Struct({ code: Schema.optionalKey(Schema.String) })),
})
const decodeWikipediaError = Schema.decodeUnknownOption(Schema.fromJsonString(WikipediaError))

const wikipedia: FreeIndex = {
  id: 'wikipedia',
  name: 'Wikipedia',
  kinds: ['web'],
  limits: { window: { requests: 10, seconds: 60 }, serial: true },
  search: ({ query, limit, endpoint }) =>
    Effect.gen(function* () {
      const request = requestOf(endpoint ?? 'https://en.wikipedia.org/w/api.php', {
        action: 'query',
        list: 'search',
        srsearch: query,
        srlimit: String(limit),
        format: 'json',
        formatversion: '2',
      })
      const { value } = yield* call({
        provider: 'wikipedia',
        request,
        schema: WikipediaResponse,
        free: true,
        limit: ({ text }) => {
          const parsed = decodeWikipediaError(text)
          return Option.isSome(parsed) && parsed.value.error?.code === 'ratelimited' ? true : undefined
        },
      })
      const error = value.error
      if (error !== undefined)
        return yield* ProviderResults.failed(
          'wikipedia',
          `wikipedia returned error ${error.code ?? 'unknown'}: ${error.info ?? ''}`,
          'Retry with fewer words, or search another index.',
        )
      const pages = value.query?.search ?? []

      return output(
        pages.map(each =>
          ProviderResults.hit({
            title: each.title,
            url: `https://en.wikipedia.org/wiki/${encodeURI(each.title.replaceAll(' ', '_')).replaceAll('?', '%3F').replaceAll('#', '%23')}`,
            snippet: each.snippet,
            publishedAt: each.timestamp,
          }),
        ),
        limit,
      )
    }),
}

// Hacker News (Algolia)

const HackerNewsResponse = Schema.Struct({
  hits: Schema.Array(
    Schema.Struct({
      objectID: Schema.String,
      title: Schema.optionalKey(Schema.NullOr(Schema.String)),
      url: Schema.optionalKey(Schema.NullOr(Schema.String)),
      story_text: Schema.optionalKey(Schema.NullOr(Schema.String)),
      created_at: Schema.optionalKey(Schema.NullOr(Schema.String)),
    }),
  ),
})

const hackernews: FreeIndex = {
  id: 'hackernews',
  name: 'Hacker News',
  kinds: ['web'],
  limits: { window: { requests: 1000, seconds: 3600 } },
  search: ({ query, limit, endpoint }) =>
    Effect.gen(function* () {
      // Algolia asks for every word unless `optionalWords` names the rest, so a long question finds nothing. A quoted
      // phrase is a person's exact wording and goes unchanged.
      const phrase = query.includes('"')
      const words = meaningfulWords(query)
      const text = words.join(' ')
      const optional = !phrase && words.length >= 2 ? { optionalWords: text } : {}
      const request = requestOf(endpoint ?? 'https://hn.algolia.com/api/v1/search', {
        query: phrase || text === '' ? query : text,
        hitsPerPage: String(limit),
        tags: 'story',
        ...optional,
      })
      const { value } = yield* call({ provider: 'hackernews', request, schema: HackerNewsResponse, free: true })

      return output(
        value.hits.map(each =>
          ProviderResults.hit({
            title: each.title,
            url: each.url ?? `https://news.ycombinator.com/item?id=${each.objectID}`,
            snippet: each.story_text,
            publishedAt: each.created_at,
          }),
        ),
        limit,
      )
    }),
}

// Wiby

const WibyResponse = Schema.Array(
  Schema.Struct({
    URL: Schema.String,
    Title: Schema.optionalKey(Schema.NullOr(Schema.String)),
    Snippet: Schema.optionalKey(Schema.NullOr(Schema.String)),
    Description: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
)

const wiby: FreeIndex = {
  id: 'wiby',
  name: 'Wiby',
  kinds: ['web'],
  limits: { window: { requests: 10, seconds: 60 }, serial: true, spacingMillis: 1_000 },
  search: ({ query, limit, endpoint }) =>
    Effect.gen(function* () {
      const request = requestOf(endpoint ?? 'https://wiby.me/json/', { q: query })
      const { value } = yield* call({ provider: 'wiby', request, schema: WibyResponse, free: true })

      return output(
        value.map(each =>
          ProviderResults.hit({
            title: each.Title,
            url: each.URL,
            snippet: each.Snippet || each.Description,
          }),
        ),
        limit,
      )
    }),
}

// OpenAlex

const OpenAlexResponse = Schema.Struct({
  results: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      doi: Schema.optionalKey(Schema.NullOr(Schema.String)),
      title: Schema.optionalKey(Schema.NullOr(Schema.String)),
      publication_date: Schema.optionalKey(Schema.NullOr(Schema.String)),
      abstract_inverted_index: Schema.optionalKey(Schema.NullOr(Schema.Record(Schema.String, Schema.Array(Schema.Number)))),
    }),
  ),
})

const abstractOf = (index: Readonly<Record<string, ReadonlyArray<number>>> | null | undefined) => {
  if (index === null || index === undefined) return ''
  const entries: Array<readonly [number, string]> = []
  for (const [word, places] of Object.entries(index)) for (const place of places) entries.push([place, word])
  return entries
    .sort((left, right) => left[0] - right[0])
    .map(([, word]) => word)
    .join(' ')
}

const openAlexRemainingIsLow = (headers: Readonly<Record<string, string>>) => {
  const remaining = headerValue(headers, 'x-ratelimit-remaining')
  const used = headerValue(headers, 'x-ratelimit-credits-used')
  return remaining !== undefined && (remaining === 0 || (used !== undefined && remaining < used))
}

const openAlexLimited = (status: number, headers: Readonly<Record<string, string>>, now: number) => {
  if (status < 400) return undefined
  if (status !== 429 && !openAlexRemainingIsLow(headers)) return undefined
  const reset = headerValue(headers, 'x-ratelimit-reset')
  return reset === undefined ? true : now + reset * 1_000
}

const openAlexPause = (headers: Readonly<Record<string, string>>, now: number) => {
  if (!openAlexRemainingIsLow(headers)) return undefined
  const reset = headerValue(headers, 'x-ratelimit-reset')
  return ProviderResults.boundedAt(reset === undefined ? now + 60_000 : now + reset * 1_000, now)
}

const openalex: FreeIndex = {
  id: 'openalex',
  name: 'OpenAlex',
  kinds: ['papers'],
  limits: { window: { requests: 100, seconds: 86_400 }, spacingMillis: 100 },
  search: ({ query, limit, endpoint }) =>
    Effect.gen(function* () {
      const words = meaningfulWords(query)
      if (words.length === 0) return { hits: [] }
      const request = requestOf(endpoint ?? 'https://api.openalex.org/works', {
        search: words.join(' '),
        per_page: String(limit),
        select: 'id,doi,title,publication_date,abstract_inverted_index',
      })
      const { value, headers } = yield* call({
        provider: 'openalex',
        request,
        schema: OpenAlexResponse,
        free: true,
        limit: ({ status, headers, now }) => openAlexLimited(status, headers, now),
      })
      const now = yield* Clock.currentTimeMillis

      return output(
        value.results.map(each =>
          ProviderResults.hit({
            title: each.title,
            url: each.doi ?? each.id,
            snippet: abstractOf(each.abstract_inverted_index),
            publishedAt: each.publication_date,
          }),
        ),
        limit,
        openAlexPause(headers, now),
      )
    }),
}

// Crossref

const CrossrefResponse = Schema.Struct({
  message: Schema.Struct({
    items: Schema.Array(
      Schema.Struct({
        title: Schema.optionalKey(Schema.Array(Schema.String)),
        DOI: Schema.optionalKey(Schema.String),
        URL: Schema.optionalKey(Schema.String),
        abstract: Schema.optionalKey(Schema.String),
        published: Schema.optionalKey(Schema.Struct({ 'date-parts': Schema.optionalKey(Schema.Array(Schema.Array(Schema.Number))) })),
      }),
    ),
  }),
})

const crossrefDate = (parts: ReadonlyArray<ReadonlyArray<number>> | undefined) => {
  const first = parts?.[0]
  const year = first?.[0]
  if (year === undefined) return null
  const bits = [String(year)]
  const month = first?.[1]
  const day = first?.[2]
  if (month !== undefined) bits.push(String(month).padStart(2, '0'))
  if (day !== undefined) bits.push(String(day).padStart(2, '0'))
  return bits.join('-')
}

const crossref: FreeIndex = {
  id: 'crossref',
  name: 'Crossref',
  kinds: ['papers'],
  limits: { serial: true, spacingMillis: 1_000 },
  search: ({ query, limit, endpoint }) =>
    Effect.gen(function* () {
      const request = requestOf(endpoint ?? 'https://api.crossref.org/works', {
        query,
        rows: String(limit),
        select: 'title,DOI,URL,abstract,published',
      })
      const { value } = yield* call({ provider: 'crossref', request, schema: CrossrefResponse, free: true })
      const hits = value.message.items.flatMap(each => {
        const url = each.URL ?? (each.DOI === undefined ? undefined : `https://doi.org/${each.DOI}`)
        if (url === undefined) return []
        return [
          ProviderResults.hit({
            title: each.title?.[0],
            url,
            snippet: each.abstract,
            publishedAt: crossrefDate(each.published?.['date-parts']),
          }),
        ]
      })

      return output(hits, limit)
    }),
}

// arXiv

const arxiv: FreeIndex = {
  id: 'arxiv',
  name: 'arXiv',
  kinds: ['papers'],
  limits: { serial: true, spacingMillis: 3_000 },
  search: ({ query, limit, endpoint }) =>
    Effect.gen(function* () {
      // arXiv requires every word, so the filler of a question would leave nothing found: only the meaningful words go.
      const words = meaningfulWords(query)
      if (words.length === 0) return { hits: [] }
      const request = requestOf(
        endpoint ?? 'https://export.arxiv.org/api/query',
        {
          search_query: words.map(word => `all:${word}`).join(' AND '),
          max_results: String(limit),
        },
        'application/atom+xml',
      )
      const { text } = yield* callText({
        provider: 'arxiv',
        request,
        free: true,
        limit: ({ status }) => (status === 503 || status === 429 ? true : undefined),
      })
      const parser = yield* Effect.promise(() => import('./arxiv.ts'))
      const hits = yield* parser.parseArxiv(text, 'arxiv')

      return output(hits, limit)
    }),
}

// Europe PMC

const EuropePmcResponse = Schema.Struct({
  resultList: Schema.Struct({
    result: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        source: Schema.String,
        title: Schema.optionalKey(Schema.NullOr(Schema.String)),
        abstractText: Schema.optionalKey(Schema.NullOr(Schema.String)),
        pubYear: Schema.optionalKey(Schema.NullOr(Schema.String)),
      }),
    ),
  }),
})

const europepmc: FreeIndex = {
  id: 'europepmc',
  name: 'Europe PMC',
  kinds: ['papers'],
  limits: { window: { requests: 60, seconds: 60 }, serial: true },
  search: ({ query, limit, endpoint }) =>
    Effect.gen(function* () {
      const words = plainWords(query)
      if (words.length === 0) return { hits: [] }
      const request = requestOf(endpoint ?? 'https://www.ebi.ac.uk/europepmc/webservices/rest/search', {
        query: words.join(' '),
        format: 'json',
        pageSize: String(limit),
        resultType: 'core',
      })
      const { value } = yield* call({ provider: 'europepmc', request, schema: EuropePmcResponse, free: true })

      return output(
        value.resultList.result.map(each =>
          ProviderResults.hit({
            title: each.title,
            url: `https://europepmc.org/article/${each.source}/${each.id}`,
            snippet: each.abstractText,
            publishedAt: each.pubYear,
          }),
        ),
        limit,
      )
    }),
}

// DOAJ

const DoajResponse = Schema.Struct({
  results: Schema.Array(
    Schema.Struct({
      bibjson: Schema.Struct({
        title: Schema.optionalKey(Schema.NullOr(Schema.String)),
        abstract: Schema.optionalKey(Schema.NullOr(Schema.String)),
        year: Schema.optionalKey(Schema.Union([Schema.String, Schema.Number])),
        link: Schema.optionalKey(
          Schema.Array(
            Schema.Struct({
              type: Schema.optionalKey(Schema.String),
              url: Schema.optionalKey(Schema.String),
            }),
          ),
        ),
        identifier: Schema.optionalKey(
          Schema.Array(
            Schema.Struct({
              type: Schema.optionalKey(Schema.String),
              id: Schema.optionalKey(Schema.String),
            }),
          ),
        ),
      }),
    }),
  ),
})

const doajUrl = (bib: (typeof DoajResponse.Type)['results'][number]['bibjson']) => {
  const fulltext = bib.link?.find(each => each.type === 'fulltext' && each.url !== undefined && each.url !== '')?.url
  if (fulltext !== undefined) return fulltext
  const doi = bib.identifier?.find(each => each.type === 'doi' && each.id !== undefined && each.id !== '')?.id
  if (doi === undefined) return undefined
  return /^https?:\/\//u.test(doi) ? doi : `https://doi.org/${doi}`
}

const doaj: FreeIndex = {
  id: 'doaj',
  name: 'DOAJ',
  kinds: ['papers'],
  limits: { serial: true, spacingMillis: 500 },
  search: ({ query, limit, endpoint }) =>
    Effect.gen(function* () {
      const words = plainWords(query)
      if (words.length === 0) return { hits: [] }
      const request = requestOf(`${endpoint ?? 'https://doaj.org/api/search/articles/'}${encodeURIComponent(words.join(' '))}`, { pageSize: String(limit) })
      const { value } = yield* call({ provider: 'doaj', request, schema: DoajResponse, free: true })
      const hits = value.results.flatMap(({ bibjson }) => {
        const url = doajUrl(bibjson)
        if (url === undefined) return []
        return [
          ProviderResults.hit({
            title: bibjson.title,
            url,
            snippet: bibjson.abstract,
            publishedAt: bibjson.year === null || bibjson.year === undefined ? null : String(bibjson.year),
          }),
        ]
      })

      return output(hits, limit)
    }),
}

// Hugging Face

const HuggingFaceResponse = Schema.Array(
  Schema.Struct({
    id: Schema.String,
    pipeline_tag: Schema.optionalKey(Schema.NullOr(Schema.String)),
    downloads: Schema.optionalKey(Schema.NullOr(Schema.Number)),
    likes: Schema.optionalKey(Schema.NullOr(Schema.Number)),
    createdAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
)

const rateLimitOf = (headers: Readonly<Record<string, string>>) => {
  const raw = headers.ratelimit
  if (raw === undefined) return {}
  const remaining = /(?:^|;)\s*r=(\d+)/u.exec(raw)?.[1]
  const seconds = /(?:^|;)\s*t=(\d+)/u.exec(raw)?.[1]
  return {
    remaining: remaining === undefined ? undefined : Number(remaining),
    seconds: seconds === undefined ? undefined : Number(seconds),
  }
}

const huggingFaceLimited = (status: number, headers: Readonly<Record<string, string>>, now: number) => {
  const limit = rateLimitOf(headers)
  if (limit.remaining === 0) return now + (limit.seconds ?? 60) * 1_000
  if (status === 429) return limit.seconds === undefined ? true : now + limit.seconds * 1_000
  return undefined
}

const huggingFacePause = (headers: Readonly<Record<string, string>>, now: number) => {
  const limit = rateLimitOf(headers)
  return limit.remaining === 0 ? ProviderResults.boundedAt(now + (limit.seconds ?? 60) * 1_000, now) : undefined
}

const huggingface: FreeIndex = {
  id: 'huggingface',
  name: 'Hugging Face',
  kinds: ['models'],
  limits: { window: { requests: 500, seconds: 300 } },
  search: ({ query, limit, endpoint }) =>
    Effect.gen(function* () {
      const request = requestOf(endpoint ?? 'https://huggingface.co/api/models', {
        search: query,
        limit: String(limit),
      })
      const { value, headers } = yield* call({
        provider: 'huggingface',
        request,
        schema: HuggingFaceResponse,
        free: true,
        limit: ({ status, headers, now }) => (status < 400 ? undefined : huggingFaceLimited(status, headers, now)),
      })
      const now = yield* Clock.currentTimeMillis
      const hits = value.map(each => {
        const bits: Array<string> = []
        if (each.pipeline_tag !== null && each.pipeline_tag !== undefined && each.pipeline_tag !== '') bits.push(each.pipeline_tag)
        if (each.downloads !== null && each.downloads !== undefined) bits.push(`${each.downloads} downloads`)
        if (each.likes !== null && each.likes !== undefined) bits.push(`${each.likes} likes`)
        return ProviderResults.hit({
          title: each.id,
          url: `https://huggingface.co/${each.id}`,
          snippet: bits.join(' · '),
          publishedAt: each.createdAt,
        })
      })

      return output(hits, limit, huggingFacePause(headers, now))
    }),
}

// GitHub

const GitHubResponse = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      full_name: Schema.String,
      html_url: Schema.optionalKey(Schema.NullOr(Schema.String)),
      description: Schema.optionalKey(Schema.NullOr(Schema.String)),
      pushed_at: Schema.optionalKey(Schema.NullOr(Schema.String)),
    }),
  ),
})

const githubPause = (headers: Readonly<Record<string, string>>, now: number) => {
  if (headers['x-ratelimit-remaining']?.trim() !== '0') return undefined
  const reset = headerValue(headers, 'x-ratelimit-reset')
  return ProviderResults.boundedAt(reset === undefined ? now + 60_000 : reset * 1_000, now)
}

const gitHubLimited = (status: number, headers: Readonly<Record<string, string>>, now: number) => {
  if (status < 400) return undefined
  return githubPause(headers, now) ?? (status === 429 ? true : undefined)
}

/** GitHub's search answers 10 requests a minute; repositories and issues share that, so each index takes half. */
const gitHubLimits = { window: { requests: 5, seconds: 60 } }

const github: FreeIndex = {
  id: 'github',
  name: 'GitHub',
  kinds: ['code', 'models'],
  limits: gitHubLimits,
  search: ({ query, limit, endpoint }) =>
    Effect.gen(function* () {
      const request = requestOf(endpoint ?? 'https://api.github.com/search/repositories', {
        q: query,
        per_page: String(limit),
      })
      const { value, headers } = yield* call({
        provider: 'github',
        request,
        schema: GitHubResponse,
        free: true,
        limit: ({ status, headers, now }) => gitHubLimited(status, headers, now),
      })
      const now = yield* Clock.currentTimeMillis

      return output(
        value.items.map(each =>
          ProviderResults.hit({
            title: each.full_name,
            url: each.html_url ?? `https://github.com/${each.full_name}`,
            snippet: each.description,
            publishedAt: each.pushed_at,
          }),
        ),
        limit,
        githubPause(headers, now),
      )
    }),
}

// GitHub issues

const GitHubIssuesResponse = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      title: Schema.String,
      html_url: Schema.optionalKey(Schema.NullOr(Schema.String)),
      body: Schema.optionalKey(Schema.NullOr(Schema.String)),
      created_at: Schema.optionalKey(Schema.NullOr(Schema.String)),
    }),
  ),
})

/**
 * All the words of a question are rarely in one title, and anywhere in the text they match unrelated issues: the first
 * three, in the title, stay on topic. GitHub refuses a query over 256 characters.
 */
const gitHubIssuesQueryMax = 256
const gitHubIssuesQualifier = ' in:title is:issue'
const gitHubIssuesWords = 3

const githubissues: FreeIndex = {
  id: 'githubissues',
  name: 'GitHub issues',
  kinds: ['code'],
  limits: gitHubLimits,
  search: ({ query, limit, endpoint }) =>
    Effect.gen(function* () {
      const words = meaningfulWords(query)
      if (words.length === 0) return { hits: [] }
      const q = wordsWithin(words.slice(0, gitHubIssuesWords), gitHubIssuesQueryMax - gitHubIssuesQualifier.length) + gitHubIssuesQualifier
      const request = requestOf(endpoint ?? 'https://api.github.com/search/issues', {
        q,
        sort: 'reactions',
        per_page: String(limit),
      })
      const { value, headers } = yield* call({
        provider: 'githubissues',
        request,
        schema: GitHubIssuesResponse,
        free: true,
        limit: ({ status, headers, now }) => gitHubLimited(status, headers, now),
      })
      const now = yield* Clock.currentTimeMillis

      return output(
        value.items.flatMap(each => {
          if (each.html_url === undefined || each.html_url === null) return []
          return [
            ProviderResults.hit({
              title: each.title,
              url: each.html_url,
              snippet: each.body,
              publishedAt: each.created_at,
            }),
          ]
        }),
        limit,
        githubPause(headers, now),
      )
    }),
}

// Stack Exchange

const StackExchangeError = Schema.Struct({
  error_id: Schema.optionalKey(Schema.Number),
  error_message: Schema.optionalKey(Schema.String),
})
const decodeStackExchangeError = Schema.decodeUnknownOption(Schema.fromJsonString(StackExchangeError))

const StackExchangeResponse = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      title: Schema.optionalKey(Schema.String),
      link: Schema.optionalKey(Schema.String),
      creation_date: Schema.optionalKey(Schema.Number),
      excerpt: Schema.optionalKey(Schema.String),
    }),
  ),
  backoff: Schema.optionalKey(Schema.Number),
  quota_remaining: Schema.optionalKey(Schema.Number),
  error_id: Schema.optionalKey(Schema.Number),
  error_message: Schema.optionalKey(Schema.String),
})

const stackExchangeLimit = (text: string, now: number) => {
  const parsed = decodeStackExchangeError(text)
  if (Option.isNone(parsed)) return undefined
  const message = parsed.value.error_message
  const seconds = message === undefined ? undefined : /more requests available in (\d+) seconds?/iu.exec(message)?.[1]
  if (seconds !== undefined) return now + Number(seconds) * 1_000
  return parsed.value.error_id === 502 ? true : undefined
}

const stackExchangePause = (body: typeof StackExchangeResponse.Type, now: number) => {
  const times: Array<number> = []
  if (body.backoff !== undefined && body.backoff > 0) times.push(now + body.backoff * 1_000)
  if (body.quota_remaining === 0) times.push(nextUtcMidnight(now))
  return times.length === 0 ? undefined : ProviderResults.boundedAt(Math.max(...times), now)
}

const stackexchange: FreeIndex = {
  id: 'stackexchange',
  name: 'Stack Exchange',
  kinds: ['code'],
  limits: { window: { requests: 300, seconds: 86_400 }, spacingMillis: 100 },
  search: ({ query, limit, endpoint }) =>
    Effect.gen(function* () {
      // Two words or more are matched as a question by /similar, which sorts by relevance. /similar answers nothing
      // for one word, so a single word goes to /search/advanced with `q`.
      const similar = meaningfulWords(query).length >= 2
      const base = endpoint ?? 'https://api.stackexchange.com/2.3'
      const request = requestOf(similar ? `${base}/similar` : `${base}/search/advanced`, {
        ...(similar ? { title: query } : { q: query }),
        site: 'stackoverflow',
        pagesize: String(limit),
        sort: 'relevance',
        order: 'desc',
      })
      const { value } = yield* call({
        provider: 'stackexchange',
        request,
        schema: StackExchangeResponse,
        free: true,
        limit: ({ text, now }) => stackExchangeLimit(text, now),
      })
      if (value.error_id !== undefined)
        return yield* ProviderResults.failed(
          'stackexchange',
          `stackexchange returned error ${value.error_id}: ${value.error_message ?? ''}`,
          'Retry with fewer words, or search another index.',
        )
      const now = yield* Clock.currentTimeMillis
      const hits = value.items.flatMap(each => {
        if (each.link === undefined) return []
        return [
          ProviderResults.hit({
            title: each.title,
            url: each.link,
            snippet: each.excerpt,
            publishedAt: each.creation_date === undefined ? null : new Date(each.creation_date * 1_000).toISOString(),
          }),
        ]
      })

      return output(hits, limit, stackExchangePause(value, now))
    }),
}

// npm

const NpmResponse = Schema.Struct({
  objects: Schema.Array(
    Schema.Struct({
      package: Schema.Struct({
        name: Schema.String,
        description: Schema.optionalKey(Schema.NullOr(Schema.String)),
        date: Schema.optionalKey(Schema.NullOr(Schema.String)),
        links: Schema.optionalKey(Schema.Struct({ npm: Schema.optionalKey(Schema.NullOr(Schema.String)) })),
      }),
    }),
  ),
})

const npm: FreeIndex = {
  id: 'npm',
  name: 'npm',
  kinds: ['code'],
  limits: { window: { requests: 30, seconds: 60 }, serial: true },
  search: ({ query, limit, endpoint }) =>
    Effect.gen(function* () {
      // npm refuses a text over 64 characters (HTTP 400): a longer question goes as its meaningful words.
      const npmTextMax = 64
      const text = query.length <= npmTextMax ? query : wordsWithin(meaningfulWords(query), npmTextMax) || query.slice(0, npmTextMax)
      const request = requestOf(endpoint ?? 'https://registry.npmjs.org/-/v1/search', {
        text,
        size: String(limit),
      })
      const { value } = yield* call({ provider: 'npm', request, schema: NpmResponse, free: true })

      return output(
        value.objects.map(({ package: each }) =>
          ProviderResults.hit({
            title: each.name,
            url: each.links?.npm ?? `https://www.npmjs.com/package/${each.name}`,
            snippet: each.description,
            publishedAt: each.date,
          }),
        ),
        limit,
      )
    }),
}

export const freeIndexes: ReadonlyArray<FreeIndex> = [
  mwmbl,
  wikipedia,
  hackernews,
  wiby,
  openalex,
  crossref,
  arxiv,
  europepmc,
  doaj,
  huggingface,
  github,
  stackexchange,
  githubissues,
  npm,
]

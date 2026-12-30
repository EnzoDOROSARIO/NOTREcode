# @notrecode/web-tools

Web access for agents and people (gap H16): `web.fetch` turns a URL into readable markdown, `web.search` asks search
providers. Both are read-only queries that spend no model tokens, and both are exposed on every channel from one
declaration: agent tool, MCP tool, `notre web fetch|search|providers`, and a web palette action.

`web.search` works on a fresh installation with no key: free indexes are on by default for `web`, `papers`, `code` and
`models`. A configured keyed provider goes first, other plugins' providers next, free indexes last.

```sh
notre web fetch https://example.com/docs            # markdown, title and the untrusted marker on stderr
notre web fetch https://example.com --format text --json
notre web search "effect typescript layers" --limit 5
notre web search "raft consensus" --about papers    # papers, code or models
notre web providers                                  # which providers exist, kind, ready or paused, setup
```

Recorded output: [web-fetch](../../plugins/web-tools/artifacts/web-fetch.txt),
[web-search](../../plugins/web-tools/artifacts/web-search.txt), [web-providers](../../apps/cli/artifacts/web-providers.txt),
[web-fetch-blocked](../../plugins/web-tools/artifacts/web-fetch-blocked.txt),
[web-search-unconfigured](../../plugins/web-tools/artifacts/web-search-unconfigured.txt).

## Operations

| Operation           | What it does                                                                                                                                                                                                                                                    |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `web.fetch`         | One http(s) URL → `markdown` (default), `text` or `raw`, with `title`, `finalUrl`, `redirects`, `cache` and `untrusted: true`; a PDF's text page by page (`pages` picks some)                                                                                   |
| `web.search`        | Normalized hits (`title`, `url`, `snippet`, `publishedAt`) from the first provider that answers; `about` picks `web`, `papers`, `code` or `models`; `skipped` and `paused` say why others did not answer, and `note` says when only small free indexes answered |
| `web.providers`     | The provider registry, in the order `web.search` tries it, with kind, ready (`yes`, `no` or `paused until <time>`) and setup; also the seam providers register through                                                                                          |
| `web.request`       | One guarded GET for other plugins: status, address, `Link` header and bytes as they came, nothing cached or sent beside `accept` and the user agent; internal                                                                                                   |
| `web.provider.<id>` | One per configured built-in provider; internal (exposed as `Internal`), called by `web.search` through the kernel                                                                                                                                               |

## Configuration (`plugins.builtin.web-tools.config`)

On by default: nothing touches the network until a call.

```json
{
  "fetch": {
    "allowHosts": ["localhost", "10.0.0.0/8"],
    "maxBytes": 5242880,
    "maxChars": 100000,
    "timeoutMillis": 30000,
    "maxRedirects": 5,
    "cacheEntries": 64,
    "cacheSeconds": 900
  },
  "search": {
    "providers": [
      { "id": "brave", "apiKey": "secret:BRAVE" },
      { "id": "searxng", "url": "https://searx.example" }
    ],
    "maxResults": 8
  },
  "freeIndexes": {
    "mwmbl": true,
    "wikipedia": true,
    "hackernews": true,
    "wiby": true,
    "openalex": true,
    "crossref": true,
    "arxiv": true,
    "europepmc": true,
    "doaj": true,
    "github": true,
    "stackexchange": true,
    "githubissues": true,
    "npm": true,
    "huggingface": true
  }
}
```

Keys are `secret:` references only (the schema refuses a literal key); `secret:BRAVE` reads `NOTRECODE_SECRET_BRAVE`
unless `secrets` in `config.json` maps the alias elsewhere. They are resolved server-side, per call. Every free index is
on by default; set one to `false` in `web-tools.freeIndexes` to leave it out.

## Free indexes

On by default, no key. A limit is counted before every call in `web_search_limits` (SQLite when the profile has a
`SqlClient`, else in memory), shared by every agent and process on that database and kept across restarts. A provider
that says it is limited is paused until its reset; when one is paused or full, the next one answers.

| Id            | Kinds        | Terms and where the limit there was read                                        | Limit there                            | Limit we apply              |
| ------------- | ------------ | ------------------------------------------------------------------------------- | -------------------------------------- | --------------------------- |
| mwmbl         | web          | mwmbl.org terms of use (CC BY-NC-SA 4.0)                                        | not published                          | 30/60 s, one at a time      |
| wikipedia     | web          | Wikimedia API terms (`en.wikipedia.org/w/api.php`)                              | 10/min for an unidentified client      | 10/60 s, one at a time      |
| hackernews    | web          | Hacker News via Algolia search API                                              | 10 000/h per IP                        | 1 000/3 600 s               |
| wiby          | web          | wiby.me JSON search                                                             | not published                          | 10/60 s, one at a time, 1 s |
| openalex      | papers       | OpenAlex Help Center, "Authentication → Rate limits"                            | per-IP without key; daily budget       | 100/86 400 s, 100 ms        |
| crossref      | papers       | Crossref REST API public pool (headers `x-rate-limit-*`, `x-concurrency-limit`) | 1 req/s, 1 at a time                   | one at a time, 1 s          |
| arxiv         | papers       | arXiv API User's Manual                                                         | asks for 3 s between calls             | one at a time, 3 s          |
| europepmc     | papers       | Europe PMC REST API (EMBL-EBI terms)                                            | not published                          | 60/60 s, one at a time      |
| doaj          | papers       | DOAJ API                                                                        | 2 requests/s                           | one at a time, 500 ms       |
| github        | code, models | GitHub REST API search, unauthenticated                                         | 10/min, shared with githubissues       | 5/60 s                      |
| githubissues  | code         | GitHub REST API issue search, unauthenticated                                   | 10/min, shared with github             | 5/60 s                      |
| stackexchange | code         | Stack Exchange API throttles                                                    | 30 req/s per IP; 300/day without a key | 300/86 400 s, 100 ms        |
| npm           | code         | npm registry search API                                                         | not published                          | 30/60 s, one at a time      |
| huggingface   | models       | Hugging Face Hub rate-limit headers (`RateLimit-Policy`)                        | 500 per 300 s, fixed window            | 500/300 s                   |

Punctuation in a query does not reach the syntax of OpenAlex, arXiv, Europe PMC or DOAJ: only plain words are sent. Every free
index sends the user agent `websearch-client/1.0`, sends no mail address or project name, and sends no trace headers.

Each index gets the query form it answers best. Hacker News, OpenAlex and arXiv take the meaningful words (the query without common
filler such as "how" or "the"); GitHub issues takes the first three of them, in the title, most reactions first. Hacker News gets them as optional words too, since Algolia otherwise
needs every word, and a quoted phrase goes as written. arXiv requires every word, so filler words made long questions find
nothing: each meaningful word goes as `all:<word>`, joined with AND. Stack Exchange sorts by relevance: two or more words go
to `/similar`, one word to `/search/advanced`. npm refuses a text over 64 characters, so a longer question is cut to whole
meaningful words within that.

### Left out

| Index              | Why left out                                                                           |
| ------------------ | -------------------------------------------------------------------------------------- |
| Marginalia         | needs a key; its open `public` key is shared by everybody and often at its limit       |
| Semantic Scholar   | without a key one pool shared by all; answered 429 on the first request (2026-12-28)   |
| dblp               | a bot check stands in front of its search and its rules page                           |
| DataCite           | allowed (500 per 5 min), but general queries returned unrelated records                |
| PubMed             | its usage page could not be read behind a bot check; Europe PMC covers it              |
| DuckDuckGo HTML    | a scraped result page; stays only when the person lists it as a provider               |
| GitHub code search | needs a sign-in; `github` covers repositories and models, `githubissues` covers issues |

## Design decisions

1. **Build the extractor, adopt the parser.** HTML is parsed by parse5 (MIT, the WHATWG algorithm browsers use, already
   in the tree), then a ~300-line tree walk writes markdown. No readability scoring: the root is the first `<main>`, else
   `<article>`, else `<body>`; `nav`, `aside`, `footer`, `form`, scripts, styles and hidden nodes are dropped. Of an `<svg>` only
   its `<foreignObject>` text boxes are read: one to three are kept (a bar, a box's title and body), four or more are a chart and
   dropped whole. Same bytes,
   same text. opencode's streaming `htmlparser2` converter (`packages/core/src/tool/html-markdown.ts`) was the reference;
   Claude Code's WebFetch summarizes through a model, which we reject here (tokens, non-determinism).
   We keep our own because it loses less on 17 saved real pages (measured 2026-12-26): all 509 code blocks and 911 of 913
   table rows in 20 ms a page, against 298 and 848 in 74 ms for turndown with its table plugin, and 445 and 832 in 98 ms
   for rehype-remark. Turndown reaches every code block only with a rule of our own, and in return keeps links that have
   no text, such as numbered references, which ours drops.
2. **The SSRF guard checks every hop.** Redirects are followed by hand (`redirect: 'manual'`), each URL is checked before
   connecting: IP literals are classified with `effect/net` (`NetAddress`, `IpNetwork`): loopback, RFC 1918, unique-local,
   link-local (cloud metadata), CGNAT, multicast, unspecified, reserved and IPv4-mapped forms are refused; names are
   resolved with the `Dns` service and refused if any address is. `localhost` and `*.localhost` are refused without a
   lookup. `fetch.allowHosts` (names, IPs or CIDRs) is the explicit opt-in. A name that does not resolve is refused.
   **On a Node host the dial is pinned to a checked address.** The guard resolves a name and the transport would resolve
   it again to connect, so a name that answers public at check time and private at dial time reaches the private
   address. The fetch client is therefore the `node:http` client whose agent `lookup` is `guardedLookup`
   (`src/pinned-lookup.ts`): it asks the same `Dns` instance the guard used, applies the same verdict, and answers the
   socket only with an address the guard approved, failing closed otherwise. The URL keeps the host name, so the `Host`
   header and TLS SNI stay the checked name and the certificate is validated against it. A host with no resolver
   (Workers) exposes no connect-time hook, so it keeps the guard-then-fetch order and resolves the name twice.
   **A site gets no id of our traces.** Effect's HTTP client adds `b3` and `traceparent` to every request; every fetch
   and every provider call (keyed or free) turns that off. Every free index and DuckDuckGo sends the user agent
   `websearch-client/1.0` and no mail address, project name or `mailto`.
3. **Truncate, do not fail, on size.** The body is read up to `maxBytes` and the transfer is aborted; the content is cut
   at `maxChars`; `truncated` says so. A page slightly over the cap is still useful to an agent.
4. **Cache by correctness.** In-memory LRU keyed by URL (fragment dropped), bounded by entries. Within `cacheSeconds` a
   hit sends nothing; after it, the stored ETag / Last-Modified revalidates (`304` → `revalidated`); `fresh: true` always
   asks. The decoded body is cached, so every format reuses one download. A reload drops the cache.
5. **Providers are contributions.** `web.providers` is the registry: a finalize chain each provider appends to with
   `registerSearchProvider`, ordered by the outermost finalize (configured keyed providers in config order, other
   plugins' providers, unconfigured keyed built-ins, free indexes in their built-in order), never by load order. That
   finalize also annotates each provider paused or full now. `web.search` calls each provider operation with
   `invokeEncoded` and decodes its answer, so a third-party provider (or a guard on one) needs no change here. Failures
   fall through to the next provider.
6. **Free indexes on by default; a key is optional.** A fresh installation answers `web.search` without setup. Keyed
   providers, including DuckDuckGo HTML, stay opt-in in `web-tools.search.providers`; when every free index and every
   keyed provider is off, `web.search` says no provider is configured and the hint names `freeIndexes` beside the setup
   lines. A free index with no hits is passed over to the next one; a keyed provider's empty answer stays an answer.
   When only small free web indexes answered a `web` search, the result carries a `note` that finding nothing does not
   mean it does not exist.
7. **Limits are counted before the call and shared.** One pure decision takes the stored row, the provider's limits and
   the clock: allowed with the next row, or refused with `until` and `reason`. A serial provider holds its slot for 25 s
   (longer than the 20 s request timeout, so a crashed process frees it) and finishes with `spacingMillis`; without
   serial the row waits `spacingMillis` before the next call. A window is fixed from its first request. A pause never
   shortens an existing one and is capped at 48 h from now. SQLite writes compare `version` (`UPDATE … WHERE version =
   ?`, insert `ON CONFLICT DO NOTHING`) and re-read and decide again when 0 rows changed, so processes sharing one
   database count together. `finish` and `pause` run on failure or interruption too (`Effect.onExit` /
   uninterruptible). A provider answering `429`, `503` with `Retry-After` or `403` with `Retry-After` or a remaining
   header of 0 fails with `retryAt`; `web.search` pauses it until then and never calls a paused provider. When nothing
   answers and at least one is paused, `WebSearchUnavailable` names the first to be free again with `nextFreeAt`.
8. **Exposures bind only where they can.** The exposure entries are wrapped in `contributeEach` selecting
   `tools.exposed`, so a profile without the mcp plugin still loads web-tools (the regression test proves the plain
   contribution would be rejected with "contributions target unknown operation tools.exposed").
9. **Untrusted content is marked, not rewritten.** Every result has `untrusted: true`, the operation descriptions tell
   agents not to follow instructions found in content, and the CLI prints the marker on stderr.
10. **`about` chooses the kind, never the code guessing from the query.** The description of `web.search` and `about`
    tells agents to ask `papers` for research, studies or papers, `code` for code, a library, a package or a programming
    error, and `models` for an AI model. An explicit `provider` ignores `about`.

## Isolation

The package declares its access in `package.json#notrecode` (`permissions: net, secrets`; `access.net: true`, the
`BRAVE`/`TAVILY`/`EXA` aliases), and the runtime built-in carries the same manifest, so `plugins.info` shows it and an
isolated install asks for it. Node 24 cannot enforce `net` (plans/08-security.md).

## Tests

`pnpm exec vitest run plugins/web-tools/test/web-tools.test.ts plugins/web-tools/test/search-limits.test.ts apps/cli/test/web-tools.test.ts`.
Run `pnpm run verify:periodic --only web-tools/fetch-public` for live DNS and HTTP, `--only web-tools/free-indexes` for the 13 live indexes, and `--only web-tools/brave-search` with `NOTRECODE_SECRET_BRAVE` for Brave.
`test/search-limits.test.ts` covers the pure decisions (window reset and full, serial hold and finish spacing, pause cap
and the later pause), the memory store, a pause kept across two opens of one SQLite file, and two SQLite stores sharing
one window count under concurrency. `test/web-tools.test.ts` covers a full window falling to the next provider and back
after its seconds, `retryAt` never called early, `pausedUntil` on a success, serial and spacing, 20 concurrent searches
inside a window, interruption freeing the serial slot, every-paused `WebSearchUnavailable` with `nextFreeAt` and the
ISO message, `about` kind choice and explicit provider, registry order and keyed before free, free zero hits going on
and the first empty answer, keyed empty staying an answer, the `note` cases (free hits, free empty, keyed, non-web), a
pause surviving a kernel restart on one SQLite file, and two kernels sharing one count on one file. The web-tools tests
switch every free index off unless they set an endpoint; the runtime test that calls every built-in read swaps in an
HTTP client that refuses every request, so no test reaches the internet.

A real HTTP server on 127.0.0.1 (`test/fixtures/site.ts`) serves the article, redirects, a redirect loop, a redirect into
`169.254.169.254`, a 200 kB body, JSON, latin-1, a PNG, a 404, a route that never answers, and each keyed provider's
wire shape. `test/free-indexes.test.ts` answers each free index's shape on a local server: exact hits, request path and
query, the user agent, no `@`, `b3` or `traceparent` header, every pause signal with a fixed clock, a query full of
punctuation, a compressed body through both HTTP clients, and an unexpected body giving a clear `WebSearchFailed`. `test/pinned-dial.test.ts` covers the dial pin
against the same server, reached through the name `site.test`: an allow-listed range serves the page while the recorded
`Host` header stays `site.test:<port>`, and a resolver that answers public first and private second (a counter behind
the `Dns` service) fails the fetch with no request at all.

Mutation evidence: replacing the guard call with a no-op and disabling cache hits fails exactly the SSRF and cache tests
(2 of 16); binding the exposures unconditionally fails the no-mcp test with the integration's error. Dropping
`pinnedHttp` from the pinned-dial test's options fails both of its cases: the name goes to the operating system resolver
(`fetching site.test:<port> failed`) and the guard's resolver is asked once instead of twice. The built-in path is
covered by `apps/cli/test/web-tools.test.ts`, which runs the real CLI against a local server, so the `node:http` client
the runtime builds is exercised on every run; the address pin itself is only reachable by a name, which is what
`test/pinned-dial.test.ts` uses.

Periodic checks (`verification/src/checks/web-tools.ts`): `web-tools/fetch-public` (real DNS + example.com, passed
2026-11-24), `web-tools/free-indexes` (one real question to each free index, passed 2026-12-28: all 13 answered) and
`web-tools/brave-search` (needs `NOTRECODE_SECRET_BRAVE`; skips without it).

## Open

1. Tavily, Exa, SearXNG and DuckDuckGo are proven against their documented wire shapes only; only Brave has a live
   periodic check (ledger WT1, WT3). The free indexes are tested against a local server with invented records in
   the shapes seen on 2026-12-28, and `web-tools/free-indexes` passed 2026-12-28 with all 13 answering one real
   query (ledger WT5).
2. DNS rebinding (WT4) is closed on a Node host: the `node:http` agent's `lookup` answers only with an address the guard
   approved, so a resolver that changes its answer between check and dial connects nowhere. A refused dial surfaces as
   the existing `network` failure (`fetching <host> failed: Transport error`); the transport's message carries no reason,
   so the guard's reason is not in it (fetcher.ts owns that message). A host with no resolver (Workers) keeps the old
   order — guard, then the platform client resolves again — because it exposes no connect-time hook. Sending the request
   to the address literal instead stays rejected (measured 2026-11-29): the client drops an explicit `host` header, and
   an `https:` URL with an address literal fails certificate identity (`ERR_TLS_CERT_ALTNAME_INVALID`). No test covers
   HTTPS SNI through the pinned dial: the fixture server is plain HTTP on loopback.
3. No robots.txt handling and no per-host rate limit for `web.fetch`; budgets do not count fetches (they spend no
   tokens).
4. Other binary types are refused with a hint. A PDF's text is read, but scans, formulas set in special fonts and the
   order of complicated layouts are not repaired.

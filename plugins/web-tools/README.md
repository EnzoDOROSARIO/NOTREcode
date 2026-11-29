# @maocode/web-tools

Web access for agents and people (gap H16): `web.fetch` turns a URL into readable markdown, `web.search` asks a search
provider. Both are read-only queries that spend no model tokens, and both are exposed on every channel from one
declaration: agent tool, MCP tool, `mao web fetch|search|providers`, and a web palette action.

```sh
mao web fetch https://example.com/docs            # markdown, title and the untrusted marker on stderr
mao web fetch https://example.com --format text --json
mao web search "effect typescript layers" --limit 5
mao web providers                                  # which providers exist, which are configured, how to set one up
```

Recorded output: [web-fetch](../../apps/cli/artifacts/web-fetch.txt),
[web-search](../../apps/cli/artifacts/web-search.txt), [web-providers](../../apps/cli/artifacts/web-providers.txt),
[web-fetch-blocked](../../apps/cli/artifacts/web-fetch-blocked.txt),
[web-search-unconfigured](../../apps/cli/artifacts/web-search-unconfigured.txt).

## Operations

| Operation           | What it does                                                                                                                                 |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `web.fetch`         | One http(s) URL → `markdown` (default), `text` or `raw`, with `title`, `finalUrl`, `redirects`, `cache` and `untrusted: true`                |
| `web.search`        | Normalized hits (`title`, `url`, `snippet`, `publishedAt`) from the first configured provider that answers; `skipped` says why others failed |
| `web.providers`     | The provider registry, in the order `web.search` tries it; also the seam providers register through                                          |
| `web.provider.<id>` | One per configured built-in provider; internal (exposed as `Internal`), called by `web.search` through the kernel                            |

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
    "providers": [{ "id": "brave", "apiKey": "secret:BRAVE" }, { "id": "searxng", "url": "https://searx.example" }, { "id": "duckduckgo" }],
    "maxResults": 8
  }
}
```

Keys are `secret:` references only (the schema refuses a literal key); `secret:BRAVE` reads `MAOCODE_SECRET_BRAVE`
unless `secrets` in `config.json` maps the alias elsewhere. They are resolved server-side, per call.

## Design decisions

1. **Build the extractor, adopt the parser.** HTML is parsed by parse5 (MIT, the WHATWG algorithm browsers use, already
   in the tree), then a ~300-line tree walk writes markdown. No readability scoring: the root is the first `<main>`, else
   `<article>`, else `<body>`; `nav`, `aside`, `footer`, `form`, scripts, styles and hidden nodes are dropped. Same bytes,
   same text. opencode's streaming `htmlparser2` converter (`packages/core/src/tool/html-markdown.ts`) was the reference;
   Claude Code's WebFetch summarizes through a model, which we reject here (tokens, non-determinism).
2. **The SSRF guard checks every hop.** Redirects are followed by hand (`redirect: 'manual'`), each URL is checked before
   connecting: IP literals are classified with `effect/net` (`NetAddress`, `IpNetwork`): loopback, RFC 1918, unique-local,
   link-local (cloud metadata), CGNAT, multicast, unspecified, reserved and IPv4-mapped forms are refused; names are
   resolved with the `Dns` service and refused if any address is. `localhost` and `*.localhost` are refused without a
   lookup. `fetch.allowHosts` (names, IPs or CIDRs) is the explicit opt-in. A name that does not resolve is refused.
3. **Truncate, do not fail, on size.** The body is read up to `maxBytes` and the transfer is aborted; the content is cut
   at `maxChars`; `truncated` says so. A page slightly over the cap is still useful to an agent.
4. **Cache by correctness.** In-memory LRU keyed by URL (fragment dropped), bounded by entries. Within `cacheSeconds` a
   hit sends nothing; after it, the stored ETag / Last-Modified revalidates (`304` → `revalidated`); `fresh: true` always
   asks. The decoded body is cached, so every format reuses one download. A reload drops the cache.
5. **Providers are contributions.** `web.providers` is the registry: a finalize chain each provider appends to with
   `registerSearchProvider`, ordered by an outermost finalize (configured first, in config order; then built-ins; then
   id), never by load order. `web.search` calls each provider operation with `invokeEncoded` and decodes its answer, so a
   third-party provider (or a guard on one) needs no change here. Failures fall through to the next provider.
6. **No provider configured is an answer, not a silent fallback.** DuckDuckGo HTML is available keyless but only when
   listed: scraping a third party's page should be the user's choice. The error lists each provider's setup line.
7. **Exposures bind only where they can.** The exposure entries are wrapped in `contributeEach` selecting
   `tools.exposed`, so a profile without the mcp plugin still loads web-tools (the regression test proves the plain
   contribution would be rejected with "contributions target unknown operation tools.exposed").
8. **Untrusted content is marked, not rewritten.** Every result has `untrusted: true`, the operation descriptions tell
   agents not to follow instructions found in content, and the CLI prints the marker on stderr.

## Isolation

The package declares its access in `package.json#maocode` (`permissions: net, secrets`; `access.net: true`, the
`BRAVE`/`TAVILY`/`EXA` aliases), and the runtime built-in carries the same manifest, so `plugins.info` shows it and an
isolated install asks for it. Node 24 cannot enforce `net` (plans/08-security.md).

## Tests

`pnpm exec vitest run plugins/web-tools apps/cli/test/web-tools.test.ts` (18 tests, under a second). A real HTTP server
on 127.0.0.1 (`test/fixtures/site.ts`) serves the article, redirects, a redirect loop, a redirect into
`169.254.169.254`, a 200 kB body, JSON, latin-1, a PNG, a 404, a route that never answers, and each provider's wire
shape. Covered: extraction (exact markdown), redirects, size caps, SSRF refusals (literals, a static resolver, a hop),
cache hit / revalidation / off, content types, timeout, provider normalization and key headers, fallback, a third-party
provider plugin, no provider configured, and loading without mcp.

Mutation evidence: replacing the guard call with a no-op and disabling cache hits fails exactly the SSRF and cache tests
(2 of 16); binding the exposures unconditionally fails the no-mcp test with the integration's error.

Periodic checks (`verification/src/checks/web-tools.ts`): `web-tools/fetch-public` (real DNS + example.com, passed
2026-11-24) and `web-tools/brave-search` (needs `MAOCODE_SECRET_BRAVE`; skips without it).

## Open

1. Tavily, Exa, SearXNG and DuckDuckGo are proven against their documented wire shapes only; only Brave has a live
   periodic check (ledger WT1, WT3).
2. DNS rebinding is blocked on the transport, not here (measured 2026-11-29): the guard resolves and checks every
   address, but the connection is dialed by the injected `HttpClient`, and neither way to pin it works with
   `FetchHttpClient`. Sending the request to the checked address keeps the socket right but the client drops an explicit
   `host` header and sends the address as the virtual host; an `https:` URL with an address literal fails certificate
   identity (`ERR_TLS_CERT_ALTNAME_INVALID`). Closing WT4 needs a connect-time hook (an agent `lookup`), which means a
   transport supplied by the host or an HTTP client of our own.
3. No robots.txt handling and no per-host rate limit; budgets do not count fetches (they spend no tokens).
4. PDF and other binary types are refused with a hint rather than converted.
